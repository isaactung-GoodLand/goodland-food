/**
 * Threads 每日草稿排程 — 建立 draft，不發布
 *
 * 由 /home/ihermes/.hermes/profiles/secretary/scripts/threads-daily.sh 呼叫。
 *
 * ⚠️ 核心安全性質：**這支腳本只寫 draft，永遠不發布。**
 *    發布必須經人工 approve（queue.ts 的 claimDue 只取 status='approved'）。
 *    這條紅線不可繞過 —— 甘田的對外發布一律先過 Isaac 的目。
 *
 * 每日節奏（依 Threads 實測建議）
 * ------------------------------
 * - 每天 2–3 則，分散早/午/晚，時段在一週內變化
 * - 一天超過 3 則會被判定垃圾內容（實測觸及掉 67%）
 *
 * 冪等
 * ----
 * 同一個自然日重跑不會重複建立草稿：
 * 用 scheduled_for 落在「當日視窗內」+ caption 前綴標記來判斷。
 */

import { readFileSync, existsSync } from 'node:fs';
import { createDraft, ensurePublishTable, listJobs } from '@/lib/social/queue';
// ⭐ 2026-12-26：回覆鏈（90 秒自回串 + 30 分鐘再回一則）
import { createReplyChain } from '@/lib/social/reply-chain';

/** 內容池檔案（由秘書 profile 的 workspace 維護） */
const CONTENT_POOL =
  process.env.THREADS_CONTENT_POOL ??
  '/home/ihermes/.hermes/profiles/secretary/workspace/threads-content-pool.json';

/** 草稿 caption 前綴標記 —— 用來辨識「本系統建立的草稿」 */
const DRAFT_MARKER = '[TH]';

/** Threads 帳號 id（不是 Page id） */
function resolveThreadsId(): string | null {
  for (const key of ['META_THREADS_ID', 'THREADS_USER_ID']) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

interface PoolItem {
  id: string;
  caption: string;
  /**
   * 公開媒體 URL（可選）— 圖片或影片
   *
   * ⚠️ 2026-12-25：內容池 JSON 實際用的是 snake_case（media_url / media_path），
   *    但這裡原本只宣告 camelCase（mediaUrl / mediaPath）→ 兩邊對不上，
   *    結果 draft 建立的 media_url / media_path 一直是 null（圖片發不出去）。
   *    現在兩種寫法都支援，snake_case 優先。
   */
  mediaUrl?: string | null;
  media_url?: string | null;
  /** 本機媒體路徑（可選）— 批次 dispatcher 會轉成公開 URL */
  mediaPath?: string | null;
  media_path?: string | null;
  /** 建議發文時段 */
  slot?: 'morning' | 'midday' | 'evening';
  /**
   * 建議時段的具體小時（可選）。
   * ⚠️ 2026-12-25：內容池 v4 改用 scheduled_time（08:00 / 12:00 / 20:00）。
   *    沒有 slot 時用它推導；有 slot 時 slot 優先。
   */
  scheduled_time?: string | null;
  /**
   * 內容類型 ⭐ 2026-12-26
   *   'culture' = 文化／知識篇（主力，每天產出）
   *   'product' = 產品篇（每兩天一則，降低廣告抗拒）
   */
  content_type?: 'culture' | 'product' | null;
  /**
   * 多圖輪播 ⭐ 2026-12-26
   *   圖片網址陣列，順序 = 輪播順序。>= 2 張 → 走 Threads CAROUSEL。
   */
  media_urls?: string[] | null;
  /** 賣場 QR Code ⭐ 2026-12-26（產品篇的最後一張圖） */
  qr_code_url?: string | null;
  /** 是否為輪播圖集（多圖 → 取第一張，其餘走串文） */
  carousel?: boolean;
  /**
   * ⭐ 2026-12-26：是否建立回覆鏈。
   *   true  = 發布後 90 秒自回串 + 30 分鐘再回一則（爆款策略）
   *   false = 不建（純功能型貼文不需要）
   */
  reply_planned?: boolean;
  /**
   * 串文的後續段落（可選）。
   * ⚠️ 2026-12-25：publisher 已支援 reply_to_id（官方參數）→
   *    主貼發布後，後續段落以 reply_to_id = 主貼 media id 依序發出。
   */
  thread_parts?: Array<{
    caption: string;
    media_path?: string | null;
    media_url?: string | null;
  }>;
}

interface ContentPool {
  items: PoolItem[];
}

/** 一天幾則，以及各時段的目標小時數（可由環境變數覆寫） */
const SLOTS: Array<{ slot: PoolItem['slot']; hour: number }> = [
  { slot: 'morning', hour: Number(process.env.THREADS_SLOT_AM ?? 8) },
  { slot: 'midday', hour: Number(process.env.THREADS_SLOT_NOON ?? 12) },
  { slot: 'evening', hour: Number(process.env.THREADS_SLOT_PM ?? 20) },
];

/** 一天最多幾則（實測超過 3 則觸及會掉 67%） */
const MAX_PER_DAY = Number(process.env.THREADS_MAX_PER_DAY ?? 3);

/** 把內容池的 scheduled_time（"08:00"）推導成 slot */
function slotFromScheduledTime(item: PoolItem): 'morning' | 'midday' | 'evening' | null {
  const raw = item.scheduled_time?.trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  if (hour < 12) return 'morning';
  if (hour < 17) return 'midday';
  return 'evening';
}

/** 依日期做一個穩定的輪替索引（不是隨機 → 內容池會平均被用到） */
function dayIndex(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date.getTime() - start.getTime()) / 86_400_000);
  return dayOfYear;
}

async function main() {
  const threadsId = resolveThreadsId();
  if (!threadsId) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: '缺少 META_THREADS_ID / THREADS_USER_ID',
      }) + '\n'
    );
    process.exitCode = 1;
    return;
  }

  if (!existsSync(CONTENT_POOL)) {
    // 沒有內容池 → 沒東西可排。正常狀態，不算錯。
    process.stdout.write(JSON.stringify({ ok: true, created: 0, reason: 'no_content_pool' }) + '\n');
    return;
  }

  let pool: ContentPool;
  try {
    pool = JSON.parse(readFileSync(CONTENT_POOL, 'utf-8')) as ContentPool;
  } catch (e) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: `內容池讀取失敗：${e instanceof Error ? e.message : String(e)}`,
      }) + '\n'
    );
    process.exitCode = 1;
    return;
  }

  const items = pool.items ?? [];
  if (items.length === 0) {
    process.stdout.write(JSON.stringify({ ok: true, created: 0, reason: 'empty_pool' }) + '\n');
    return;
  }

  await ensurePublishTable();

  // ── 冪等檢查：今天是否已經建過草稿 ──
  //
  // ⚠️ 2026-12-26 修正（實測 bug，重建 11 筆草稿）：
  //
  //    冪等鍵必須是「**排定的那一天（本地時區）**」。
  //
  //    錯法 1：拿 created_at 的「當日」比對
  //      → 排程跨午夜重跑時，created_at 落在不同日 → 誤判為「還沒排」→ 重複建立。
  //    錯法 2（本來想改成這個，仍然錯）：拿 scheduled_for 的 UTC 日期比對
  //      → scheduled_for 是 UTC，但 slot（08:00/12:00/20:00） 是**本地時間**換算過去的。
  //      本地 2026-12-26 08:00 = UTC 2026-12-26 00:00（因為台灣是 UTC+8，
  //      08:00 本地 → 00:00 UTC），日期剛好跨日 → 兩邊的「日期」永遠對不上。
  //
  //    正確做法：**兩邊都先換算成本地時區的日期**再比對。
  //      - 草稿的排定日：scheduled_for 轉本地時區後取日期
  //      - 今天的排定日：now 轉本地時區後取日期
  //    這樣不論何時重跑（跨午夜也一樣），只要「目標排定日」排滿就不會重建。
  const now = new Date();

  /** 把時間換算成本地時區後取 YYYY-MM-DD */
  const localDayKey = (raw: string | Date | null | undefined): string | null => {
    if (!raw) return null;
    const d = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    // toLocaleDateString('en-CA') 會給 YYYY-MM-DD（en-CA 的日期格式就是 ISO）
    return d.toLocaleDateString('en-CA');
  };

  const todayKey = localDayKey(now);

  const existing = await listJobs('draft', 200);
  const alreadyToday = existing.filter((j) => {
    if (j.platform !== 'threads') return false;
    if (!j.caption?.startsWith(DRAFT_MARKER)) return false;
    // 用 scheduled_for 的本地日期當排定日鍵；沒有才退回 created_at
    //
    // ⚠️ 2026-12-26 修正：原本寫成
    //    `localDayKey(j.scheduled_for) ?? localDayKey(j.created_at) === todayKey`
    //    但 `??` 優先級高於 `===` → 實際是「只要有 scheduled_for 就回傳它」
    //    → 任何舊草稿都被算成「今天已排過」→ 排程永遠不重建。
    //    （實測：4 筆 v4 舊草稿排定在今天，內容卻是舊版，
    //      導致 v5 內容池永遠排不出來，#2154 696 bytes 超標卡住審核台。）
    const dayKey =
      localDayKey(j.scheduled_for) ?? localDayKey(j.created_at);
    return dayKey === todayKey;
  });

  if (alreadyToday.length >= MAX_PER_DAY) {
    process.stdout.write(
      JSON.stringify({
        ok: true,
        created: 0,
        reason: 'already_scheduled',
        existing_today: alreadyToday.length,
        day_key: todayKey,
      }) + '\n'
    );
    return;
  }

  // ── 挑今天的項目 ──
  //
  // ⭐ 2026-12-26 內容策略（爆款目標）：
  //   - 文化／知識篇是主力，每天都要有
  //   - 產品篇每 N 天才出一則（避免觀眾對廣告產生抗拒）
  //   - 一天最多 MAX_PER_DAY 則
  //
  // 實作：先用 dayIndex 決定「今天該不該有產品篇」，
  //      再從兩個子池（culture / product）分別輪替取用。
  const need = MAX_PER_DAY - alreadyToday.length;
  const base = dayIndex(now);

  const cultureItems = items.filter((i) => (i.content_type ?? 'product') === 'culture');
  const productItems = items.filter((i) => (i.content_type ?? 'product') === 'product');

  // 每 PRODUCT_EVERY_N 天出一則產品篇（預設 2 = 每兩天一則）
  const PRODUCT_EVERY_N = Number(process.env.THREADS_PRODUCT_EVERY_N ?? 2);
  const wantProduct =
    productItems.length > 0 && base % PRODUCT_EVERY_N === 0;

  const picked: Array<{ item: PoolItem; when: Date }> = [];

  // ── 選取：文化篇優先，產品篇依週期插入 ──
  const queue: PoolItem[] = [];

  if (wantProduct && productItems.length > 0) {
    // 產品篇排在當天的最後一格（早上文化、晚上產品 → 不會一開頭就像廣告）
    const p = productItems[base % productItems.length];
    queue.push(p);
  }
  for (let i = 0; i < cultureItems.length; i++) {
    queue.push(cultureItems[(base + i) % cultureItems.length]);
  }

  let qi = 0;
  while (picked.length < need && qi < queue.length) {
    const item = queue[qi++];
    if (picked.some((p) => p.item.id === item.id)) continue;

    const slotDef = SLOTS[picked.length % SLOTS.length];
    const when = new Date(now);

    // ⚠️ 2026-12-25：優先用 item 自己的 scheduled_time（內容池 v4 格式），
    //    沒有才用 slot 順序。
    const itemSlot = item.slot ?? slotFromScheduledTime(item);
    if (itemSlot) {
      const def = SLOTS.find((s) => s.slot === itemSlot);
      if (def) when.setHours(def.hour, 0, 0, 0);
    } else {
      when.setHours(slotDef.hour, 0, 0, 0);
    }

    // 同一時段的第二則 → 往後推 30 分鐘
    // ⚠️ 2026-12-25 修正：內容池 v4 有多則都寫 08:00，
    //    原本會全部排在同一秒 → dispatcher 一次取多筆，順序不確定。
    //    錯開 30 分鐘讓每則有獨立時間窗，也讓「一天 2-3 則」的節奏成立。
    const sameSlot = picked.filter((p) => p.when.getHours() === when.getHours());
    if (sameSlot.length > 0) {
      when.setMinutes(when.getMinutes() + 30 * sameSlot.length);
    }

    // 若今天的時段已經過了（現在晚於該時段），順延到明天同一時段
    if (when <= now) {
      when.setDate(when.getDate() + 1);
    }

    picked.push({ item, when });
  }

  // 依時間排序（產品篇排在後面）
  picked.sort((a, b) => a.when.getTime() - b.when.getTime());

  // ── 建立 draft ──
  const created: Array<{ id: number; item: string; scheduled_for: string }> = [];

  for (const { item, when } of picked) {
    try {
      const job = await createDraft({
        platform: 'threads',
        target_account_id: threadsId,
        media_url: item.media_url ?? item.mediaUrl ?? null,
        media_path: item.media_path ?? item.mediaPath ?? null,
        // ⭐ 2026-12-26：多圖輪播 + QR Code + 內容類型
        media_urls: item.media_urls ?? null,
        qr_code_url: item.qr_code_url ?? null,
        content_type: item.content_type ?? 'product',
        // caption 前綴標記：讓之後能辨識、也能避免重複
        caption: `${DRAFT_MARKER} ${item.caption}`,
      });

      // 直接排程時間（createDraft 不帶 scheduled_for）
      const { pool: dbPool } = await import('@/lib/db');
      await dbPool.query(
        `UPDATE social_publish_jobs
            SET scheduled_for = $2, updated_at = NOW()
          WHERE id = $1`,
        [job.id, when.toISOString()]
      );

      created.push({
        id: job.id,
        item: item.id,
        scheduled_for: when.toISOString(),
      });

      // ── ⭐ 2026-12-27：建立回覆鏈（發文後立刻 + 15 分鐘）──
      //
      // Isaac：「在發文後同時馬上貼第一個回覆，在設定時 15 分鐘發第二個
      //       不同內容的回覆，後續不用再發新的」
      // → 這是**所有**主貼的預設行為 → 不再看 reply_planned。
      //
      // 爆款策略（workspace/threads-viral-playbook.md §2.3 / §6）：
      //   發布後立刻自回一則 → 串深度直接翻倍
      //   發布後 15 分鐘再回一則 → 換角度重述
      //
      // ⚠️ 回覆一律是 draft（要人工核准），且 scheduled_for 留 NULL
      //    → 真正的「該發時間」由 claimDue 用「主貼 published_at + delay」算；
      //    「立刻」那則由 dispatcher 在主貼發布後直接接著送（見 publishImmediateReplies）。
      try {
        const replies = await createReplyChain(job.id, item.caption, {
          platform: 'threads',
          target_account_id: threadsId,
          media_url: item.media_url ?? item.mediaUrl ?? null,
          media_path: item.media_path ?? item.mediaPath ?? null,
        });
        for (const r of replies) {
          created.push({
            id: r.jobId,
            item: `${item.id}#reply${r.afterSeconds}s`,
            scheduled_for: `主貼發布後 ${
              r.afterSeconds === 0 ? '立刻' : `${r.afterSeconds / 60} 分鐘`
            }`,
          });
        }
        if (replies.length > 0) {
          process.stdout.write(
            JSON.stringify({
              ok: true,
              event: 'reply_chain_created',
              parent: job.id,
              replies: replies.map((r) => ({
                id: r.jobId,
                afterSeconds: r.afterSeconds,
                role: r.role,
                templateId: r.templateId,
                purpose: r.purpose,
                chars: r.text.length,
              })),
            }) + '\n'
          );
        }
      } catch (e) {
        // 回覆鏈建立失敗不影響主貼
        process.stdout.write(
          JSON.stringify({
            ok: true,
            event: 'reply_chain_failed',
            parent: job.id,
            error: String(e).slice(0, 200),
          }) + '\n'
        );
      }

      // ── 串文的後續段落 ──
      //
      // ⚠️ 2026-12-25：官方確認 Threads API 有 reply_to_id → 可以程式串文。
      //    後續段落排同一時間，並用 reply_to_job_id 指向主貼。
      //    dispatcher 發主貼拿到 media id 後，自動帶 reply_to_id 發出去。
      //
      //    段落時間往後推 2 分鐘（避免同秒進佇列造成順序不確定）。
      const parts = item.thread_parts ?? [];
      for (let pi = 0; pi < parts.length; pi++) {
        const part = parts[pi];
        const partWhen = new Date(when.getTime() + (pi + 1) * 2 * 60_000);
        const partJob = await createDraft({
          platform: 'threads',
          target_account_id: threadsId,
          media_url: part.media_url ?? null,
          media_path: part.media_path ?? null,
          caption: `${DRAFT_MARKER} ${part.caption}`,
          reply_to_job_id: job.id,
        });
        await dbPool.query(
          `UPDATE social_publish_jobs
              SET scheduled_for = $2, updated_at = NOW()
            WHERE id = $1`,
          [partJob.id, partWhen.toISOString()]
        );
        created.push({
          id: partJob.id,
          item: `${item.id}#part${pi + 1}`,
          scheduled_for: partWhen.toISOString(),
        });
      }
    } catch (e) {
      process.stdout.write(
        JSON.stringify({
          ok: false,
          error: `建立草稿失敗（${item.id}）：${e instanceof Error ? e.message : String(e)}`,
        }) + '\n'
      );
      process.exitCode = 1;
      return;
    }
  }

  process.stdout.write(
    JSON.stringify({
      ok: true,
      created: created.length,
      drafts: created,
      note: '草稿待人工核准後才會發布',
    }) + '\n'
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stdout.write(JSON.stringify({ ok: false, error: message.slice(0, 300) }) + '\n');
  process.exitCode = 1;
});
