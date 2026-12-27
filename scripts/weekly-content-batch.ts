/**
 * 週五批次：產生「下週所有內容」草稿（FB / IG / Threads 三平台）
 *
 * ⭐ 2026-12-26 新增（Isaac：「每週五自動生成下週所有的內容及提醒等我核准」
 *   +「包括 3 平台的內容，可相同及差異」）。
 *
 * 三平台的內容策略
 * ----------------
 * Isaac 說「可相同及差異」→ 實作成三種模式（由內容池 item 指定）：
 *
 *   | mode      | Threads           | FB / IG                  | 用途           |
 *   |-----------|-------------------|--------------------------|----------------|
 *   | `same`    | 完整文案          | 完整文案（同字）          | 文化知識篇     |
 *   | `threads` | 精簡版（≤500 字） | 完整版（≤2200 字）       | 平台長度差異   |
 *   | `per_platform` | 各自指定 caption | 各自指定              | 完全客製       |
 *
 * 為什麼 Threads 要精簡版
 *   Threads 文字上限 **500 字元**（官方；中文 1 字 = 1 字元，emoji 變色 selector 算 2）
 *   FB / IG 上限 **2200 字元**
 *   → 同一則 800 字的文案在 Threads 會被截斷 → 結尾斷掉很難看
 *   → 所以 Threads 用精簡版、FB/IG 用完整版。
 *
 * ⚠️ 核心安全性質：**這支腳本只寫 draft，永遠不發布。**
 *    發布必須經 Isaac 在審核台 approve（queue.ts 的 claimDue 只取 approved）。
 *
 * ⚠️ 冪等設計：重跑不會重複建立
 *    - 同一週同一天已排滿 → 跳過
 *    - 相同內容簽章 → createDraft 內建的去重閘門擋下
 *
 * 用法：npx tsx scripts/weekly-content-batch.ts
 */

import { readFileSync, existsSync } from 'node:fs';
import { createDraft, ensurePublishTable, listJobs } from '@/lib/social/queue';
// ⭐ 2026-12-27：每則主貼都要帶自回覆鏈（發文後立刻 + 15 分鐘）
import { createReplyChain } from '@/lib/social/reply-chain';
import { pool } from '@/lib/db';
import { truncateToChars } from '@/lib/social/text-length';

/** 內容池檔案 */
const CONTENT_POOL =
  process.env.THREADS_CONTENT_POOL ??
  '/home/ihermes/.hermes/profiles/secretary/workspace/threads-content-pool.json';

/** 草稿 caption 前綴標記 */
const DRAFT_MARKER = '[TH]';

/** 一天幾則（實測超過 3 則觸及會掉 67%） */
const MAX_PER_DAY = Number(process.env.THREADS_MAX_PER_DAY ?? 3);

/** 時段（小時） */
const SLOTS = [
  { slot: 'morning', hour: Number(process.env.THREADS_SLOT_AM ?? 8) },
  { slot: 'midday', hour: Number(process.env.THREADS_SLOT_NOON ?? 12) },
  { slot: 'evening', hour: Number(process.env.THREADS_SLOT_PM ?? 20) },
];

/** 每 N 天出一則產品篇（避免觀眾對廣告產生抗拒） */
const PRODUCT_EVERY_N = Number(process.env.THREADS_PRODUCT_EVERY_N ?? 2);

/** Threads 文字上限（官方 500 字元） */
const THREADS_LIMIT = 500;

type Platform = 'threads' | 'facebook' | 'instagram';

/**
 * 三平台的文字上限。
 * ⚠️ Threads 500、FB/IG 2200（實測值，見 publish-*.ts）
 */
const PLATFORM_TEXT_LIMIT: Record<Platform, number> = {
  threads: THREADS_LIMIT,
  facebook: 2200,
  instagram: 2200,
};

/**
 * 內容池 item 的平台分發模式。
 *
 * - `same`（預設）：三平台用同一份文案（但 Threads 會截到 500 字）
 * - `threads`：Threads 用 `caption`（精簡版），FB/IG 用 `caption_full`（完整版）
 * - `per_platform`：三平台各自在 `captions` 裡指定
 */
type DistributionMode = 'same' | 'threads' | 'per_platform';

interface PoolItem {
  id: string;
  caption: string;
  /** 完整版文案（mode='threads' 時給 FB/IG 用） */
  caption_full?: string | null;
  /** 各平台專屬文案（mode='per_platform' 時用） */
  captions?: Partial<Record<Platform, string>> | null;
  /** 分發模式（預設 same） */
  distribution?: DistributionMode | null;
  /** 只發到這些平台（不填 = 三平台都發） */
  platforms?: Platform[] | null;
  mediaUrl?: string | null;
  media_url?: string | null;
  mediaPath?: string | null;
  media_path?: string | null;
  media_urls?: string[] | null;
  qr_code_url?: string | null;
  slot?: 'morning' | 'midday' | 'evening';
  scheduled_time?: string | null;
  content_type?: 'culture' | 'product' | null;
  reply_planned?: boolean;
}

/** 各平台的目標帳號 id */
interface PlatformTargets {
  threads: string | null;
  facebook: string | null;
  instagram: string | null;
}

function resolveTargets(): PlatformTargets {
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = process.env[k];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return null;
  };
  return {
    threads: pick('META_THREADS_ID', 'THREADS_USER_ID'),
    facebook: pick('META_PAGE_ID', 'FB_PAGE_ID'),
    instagram: pick('META_IG_ID', 'IG_ACCOUNT_ID'),
  };
}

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

/**
 * ⭐ 依分發模式算出某平台的文案。
 *
 * @param item 內容池 item
 * @param platform 目標平台
 * @returns { text, truncated }
 */
export function resolveCaptionForPlatform(
  item: PoolItem,
  platform: Platform
): { text: string; truncated: boolean } {
  const mode: DistributionMode = item.distribution ?? 'same';

  let raw: string;
  if (mode === 'per_platform' && item.captions?.[platform]) {
    raw = item.captions[platform] as string;
  } else if (mode === 'threads') {
    // Threads 用精簡版；FB/IG 用完整版（沒有完整版就用精簡版）
    raw =
      platform === 'threads'
        ? item.caption
        : (item.caption_full ?? item.caption);
  } else {
    raw = item.caption;
  }

  const limit = PLATFORM_TEXT_LIMIT[platform];
  return truncateToChars(raw, limit);
}

/** 下一個星期一（今天若是週五 → 下週一） */
function nextMonday(from: Date): Date {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay(); // 0=週日
  const daysUntilMonday = dow === 0 ? 1 : 8 - dow;
  d.setDate(d.getDate() + daysUntilMonday);
  return d;
}

/** 本地時區的日期鍵（YYYY-MM-DD） */
function localDayKey(d: Date): string {
  return d.toLocaleDateString('en-CA');
}

async function main() {
  const targets = resolveTargets();

  if (!existsSync(CONTENT_POOL)) {
    process.stdout.write(
      JSON.stringify({ ok: true, created: 0, reason: 'no_content_pool' }) + '\n'
    );
    return;
  }

  let poolData: { items?: PoolItem[] };
  try {
    poolData = JSON.parse(readFileSync(CONTENT_POOL, 'utf-8'));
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

  const items = poolData.items ?? [];
  if (items.length === 0) {
    process.stdout.write(
      JSON.stringify({ ok: true, created: 0, reason: 'empty_pool' }) + '\n'
    );
    return;
  }

  await ensurePublishTable();

  const monday = nextMonday(new Date());
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);

  const created: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];

  const cultureItems = items.filter((i) => (i.content_type ?? 'product') === 'culture');
  const productItems = items.filter((i) => (i.content_type ?? 'product') === 'product');

  /** 有設定目標 id 的平台 */
  const activePlatforms = (Object.keys(targets) as Platform[]).filter(
    (p) => targets[p]
  );

  // 依序走過 7 天
  for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
    const day = new Date(monday);
    day.setDate(day.getDate() + dayOffset);
    const dayKey = localDayKey(day);

    // ── 冪等：這一天是否已經排滿 ──
    // ⚠️ 分平台算（FB 排滿不代表 Threads 也排滿 → 三平台可以各排各的）
    const existing = await listJobs('draft', 500);
    const allExisting = [...existing];
    for (const st of ['approved', 'needs_review'] as const) {
      allExisting.push(...(await listJobs(st, 500)));
    }

    const countThatDay = (platform: Platform): number =>
      allExisting.filter((j) => {
        if (j.platform !== platform) return false;
        if (!j.caption?.startsWith(DRAFT_MARKER)) return false;
        const jDay = j.scheduled_for
          ? localDayKey(new Date(j.scheduled_for))
          : localDayKey(new Date(j.created_at));
        return jDay === dayKey;
      }).length;

    // ── 挑選 ──
    const base = Math.floor(
      (day.getTime() - new Date(day.getFullYear(), 0, 0).getTime()) / 86_400_000
    );
    const wantProduct =
      productItems.length > 0 && base % PRODUCT_EVERY_N === 0;

    const queue: PoolItem[] = [];
    if (wantProduct && productItems.length > 0) {
      queue.push(productItems[base % productItems.length]);
    }
    for (let i = 0; i < cultureItems.length; i++) {
      queue.push(cultureItems[(base + i) % cultureItems.length]);
    }

    // ── 依平台各自排（每個平台用同一批 item，但時間可能不同）──
    for (const platform of activePlatforms) {
      const targetId = targets[platform];
      if (!targetId) continue;

      const already = countThatDay(platform);
      if (already >= MAX_PER_DAY) {
        skipped.push({
          platform,
          day: dayKey,
          reason: 'already_scheduled',
          count: already,
        });
        continue;
      }
      const need = MAX_PER_DAY - already;

      const picked: Array<{ item: PoolItem; when: Date }> = [];
      let qi = 0;
      while (picked.length < need && qi < queue.length) {
        const item = queue[qi++];
        if (picked.some((p) => p.item.id === item.id)) continue;

        const slotDef = SLOTS[picked.length % SLOTS.length];
        const when = new Date(day);
        const itemSlot = item.slot ?? slotFromScheduledTime(item);
        if (itemSlot) {
          const def = SLOTS.find((s) => s.slot === itemSlot);
          if (def) when.setHours(def.hour, 0, 0, 0);
        } else {
          when.setHours(slotDef.hour, 0, 0, 0);
        }

        // 同一時段第二則 → 往後推 30 分鐘
        const sameSlot = picked.filter((p) => p.when.getHours() === when.getHours());
        if (sameSlot.length > 0) {
          when.setMinutes(when.getMinutes() + 30 * sameSlot.length);
        }

        picked.push({ item, when });
      }
      picked.sort((a, b) => a.when.getTime() - b.when.getTime());

      // ── 建立 draft ──
      for (const { item, when } of picked) {
        // item 可以指定只發某些平台
        if (item.platforms && !item.platforms.includes(platform)) {
          skipped.push({
            platform,
            day: dayKey,
            item: item.id,
            reason: 'platform_excluded',
          });
          continue;
        }

        const { text, truncated } = resolveCaptionForPlatform(item, platform);
        const caption = `${DRAFT_MARKER} ${text}`;

        try {
          const job = await createDraft({
            platform,
            target_account_id: targetId,
            media_url: item.media_url ?? item.mediaUrl ?? null,
            media_path: item.media_path ?? item.mediaPath ?? null,
            media_urls: item.media_urls ?? null,
            qr_code_url: item.qr_code_url ?? null,
            content_type: item.content_type ?? 'product',
            caption,
          });

          await pool.query(
            `UPDATE social_publish_jobs
                SET scheduled_for = $2, updated_at = NOW()
              WHERE id = $1`,
            [job.id, when.toISOString()]
          );

          created.push({
            id: job.id,
            platform,
            item: item.id,
            day: dayKey,
            scheduled_for: when.toISOString(),
            truncated,
          });

          // ⭐ 2026-12-27：建立自回覆鏈（發文後立刻 + 15 分鐘）
          //
          // Isaac：「在發文後同時馬上貼第一個回覆，在設定時 15 分鐘發第二個
          //       不同內容的回覆，後續不用再發新的」
          // → 這是**所有**主貼的預設行為，不是可選項 → 不看 reply_planned。
          //
          // ⚠️ 回覆一律是 draft（要人工核准）；核准主貼時會連帶核准（見 queue.ts
          //    的 approveWithReplies）→ Isaac 不用另外按兩次。
          const replies = await createReplyChain(job.id, text, {
            platform,
            target_account_id: targetId,
            media_url: item.media_url ?? item.mediaUrl ?? null,
            media_path: item.media_path ?? item.mediaPath ?? null,
          });
          for (const r of replies) {
            created.push({
              id: r.jobId,
              platform,
              item: `${item.id}#reply${r.afterSeconds}s`,
              day: dayKey,
              scheduled_for: `主貼發布後 ${
                r.afterSeconds === 0 ? '立刻' : `${r.afterSeconds / 60} 分鐘`
              }`,
              truncated: false,
            });
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (e instanceof Error && e.name === 'DuplicateContentError') {
            skipped.push({
              platform,
              day: dayKey,
              item: item.id,
              reason: 'duplicate',
              detail: msg,
            });
          } else {
            failed.push({
              platform,
              day: dayKey,
              item: item.id,
              error: msg,
            });
          }
        }
      }
    }
  }

  const result = {
    ok: failed.length === 0,
    week: {
      from: localDayKey(monday),
      to: localDayKey(sunday),
    },
    platforms: activePlatforms,
    created_count: created.length,
    skipped_count: skipped.length,
    failed_count: failed.length,
    created,
    skipped,
    failed,
  };
  process.stdout.write(JSON.stringify(result) + '\n');
}

main().catch((e) => {
  process.stdout.write(
    JSON.stringify({
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    }) + '\n'
  );
  process.exitCode = 1;
});
