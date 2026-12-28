/**
 * Threads 回覆鏈（自回串加速）
 *
 * ⭐ 2026-12-27：Isaac 重新定調回覆策略。
 *
 *   「在發文後同時馬上貼第一個回覆，在設定時 15 分鐘發第二個不同內容的回覆，
 *     後續不用再發新的」
 *
 * → 兩則就好，不要無限回覆：
 *   1. **立刻**：主貼發布後馬上自回一則（不再等 90 秒）
 *   2. **15 分鐘後**：再回一則**不同內容**的
 *   3. 之後不再發新的回覆
 *
 * ⚠️ 關於「90 秒」的真相（2026-12-27 實測）
 * ------------------------------------------
 * 原本排程是「90 秒自回串」，但實際上做不到 90 秒：
 *   - 回覆 job 的「該發時間」= 主貼 published_at + reply_after_seconds
 *   - dispatcher 是 **cron 每 15 分鐘跑一次**
 *   - → 主貼 12:00 發布 → 12:15 的 dispatcher 才撈得到 → 實際延遲 15 分鐘
 *   - 而且下一輪可能更晚（cron 與發布時間不對齊）
 *
 * → 所以「馬上」不能靠 cron 輪詢，必須靠 **dispatcher 內部主貼發布後
 *   直接接著發回覆**（見 dispatcher.ts 的 publishReplyChain）。
 *   這才是真正的「馬上」（同一個 process 裡，主貼 publish 回傳後接著送回覆）。
 *
 * Isaac 的補充：「90 秒是最多 90 秒，所以可以比較少」
 * → 那就**不要**用 90 秒這個時間軸，**直接馬上發**（0 秒 = 緊接著主貼）。
 *
 * ⚠️ 安全閘門（沿用既有紅線）：
 *   - 這裡只建立 **draft**（status='draft'），一律要人工核准
 *   - 回覆 job 的 scheduled_for 設為 NULL → 不會被一般排程誤發
 *   - 主貼沒發布 → 回覆不會被取件（claimDue 的 EXISTS 條件）
 */

import { createDraft, type CreateDraftInput } from '@/lib/social/queue';
import { buildReplyText, type ReplyRole } from '@/lib/social/reply-copy';
import { pool } from '@/lib/db';

/**
 * 回覆的延遲設定。
 *
 * ⭐ 2026-12-27：改為「立刻 + 15 分鐘」，且只有這兩則。
 *
 * afterSeconds = 0    → 立刻（主貼發布後同一個 dispatcher 批次直接接著發）
 * afterSeconds = 900  → 15 分鐘後（cron 下一輪撈得到）
 *
 * ⚠️ 900 秒的延遲**必須 ≥ 15 分鐘**，不然 cron 每 15 分鐘跑一次會讓它
 *    在 15 分鐘內被撈走 → 變成「隨時」而不是「15 分鐘後」。
 *    實際上 900 秒 + cron 15 分鐘 → 最晚 30 分鐘後發（最壞情況）。
 */
export const REPLY_CHAIN_PLAN = [
  {
    /** 相對主貼發布的延遲（秒）→ 0 = 立刻接著發 */
    afterSeconds: 0,
    /** 文案角色 → 決定用哪組模板 */
    role: 'supplement' as ReplyRole,
    /** 這一則在做什麼（記錄用） */
    purpose: '發布後立刻自回一則：補充主文沒說完的那一段',
  },
  {
    /** 15 分鐘後 */
    afterSeconds: 900,
    role: 'reflect' as ReplyRole,
    purpose: '發布後 15 分鐘：換個角度重述，留一個可接的點',
  },
] as const;

/**
 * 建立一則回覆的 job（draft 狀態，要人工核准）。
 *
 * @param parentJobId 主貼 job id
 * @param parentCaption 主貼的**乾淨**文字（已剝掉 [TH] marker）
 * @param base        主貼的建立參數（platform / target / media）
 */
export async function createReplyJob(
  parentJobId: number,
  parentCaption: string,
  plan: (typeof REPLY_CHAIN_PLAN)[number],
  base: Pick<
    CreateDraftInput,
    'platform' | 'target_account_id' | 'media_path' | 'media_url'
  >
) {
  // 用 parentJobId + afterSeconds 當 seed → 同一則主貼的同一個時機永遠是同一段文案
  const { text, templateId } = buildReplyText(
    parentCaption,
    plan.role,
    parentJobId + plan.afterSeconds
  );

  const job = await createDraft({
    platform: base.platform,
    target_account_id: base.target_account_id,
    // ⚠️ 回覆是**純文字** → 不帶任何媒體。
    //    原本沿用主貼的 media_url/media_path → 回覆被發成「帶圖貼文」，
    //    這正是 2026-12-27 #3969/#3970 實測失敗（驗證抓到別篇內容）的根因之一。
    //    → 回覆一律不帶媒體（media_path / media_url / media_urls 全空）。
    media_path: null,
    media_url: null,
    media_urls: null,
    qr_code_url: null,
    content_type: 'reply',
    caption: text,
    reply_to_job_id: parentJobId,
    reply_after_seconds: plan.afterSeconds,
    reply_style: plan.role,
  });

  return { job, text, templateId, purpose: plan.purpose };
}

/**
 * ⭐ 2026-12-28：確保某則主貼**有**回覆鏈；沒有就補建。
 *
 * 為什麼需要這個（實測事故）
 * ----------------------------
 * Isaac：「4 分鐘並沒有第一則回覆」
 *
 * 根因：`createReplyChain()` 只在**建立草稿當下**跑，沒有 backfill。
 * 12-26 建的那批草稿（第一版程式）永遠沒有回覆鏈 → 主貼發出去也沒有自回覆。
 *
 * → 光靠 backfill 腳本不夠 → **未來**每一筆新草稿都要保證有。
 *   → 把「保證有回覆鏈」放在**核准時**（最後一道關卡）→ 結構性修好。
 *
 * 為什麼放在核准時（而不是建立時）
 * --------------------------------
 *   - 建立草稿的路徑很多（每日排程 / 週五批次 / 手動 API / 腳本）→ 容易漏
 *   - 核准只有一條路徑（approveWithReplies / approveGroup）→ 不會漏
 *   - 核准時才知道「這則真的要發出去」→ 該不該配自回覆才知道
 *
 * ⚠️ 補建的是 **draft** → 會在同一個交易流程裡被連帶核准（見 queue.ts）。
 *
 * @returns 回覆 job id 陣列（已存在的 + 新建的）
 */
export async function ensureReplyChain(
  parentJobId: number,
  parentCaption: string,
  base: Pick<
    CreateDraftInput,
    'platform' | 'target_account_id' | 'media_path' | 'media_url'
  >
): Promise<number[]> {
  // 已經有回覆鏈 → 不動（避免重複建立）
  const { rows } = await pool.query(
    `SELECT id FROM social_publish_jobs
      WHERE reply_to_job_id = $1
        AND status IN ('draft', 'approved', 'publishing', 'published')
      LIMIT 1`,
    [parentJobId]
  );
  if (rows.length > 0) {
    const { rows: all } = await pool.query(
      `SELECT id FROM social_publish_jobs WHERE reply_to_job_id = $1`,
      [parentJobId]
    );
    return all.map((r) => Number(r.id));
  }

  // 沒有 → 補建
  const created = await createReplyChain(parentJobId, parentCaption, base);
  return created.map((c) => c.jobId);
}

/**
 * 為一則主貼建立整條回覆鏈。
 *
 * @returns 建立的回覆 job 陣列
 */
export async function createReplyChain(
  parentJobId: number,
  parentCaption: string,
  base: Pick<
    CreateDraftInput,
    'platform' | 'target_account_id' | 'media_path' | 'media_url'
  >
): Promise<
  Array<{
    jobId: number;
    afterSeconds: number;
    role: ReplyRole;
    templateId: string;
    text: string;
    purpose: string;
  }>
> {
  const out: Array<{
    jobId: number;
    afterSeconds: number;
    role: ReplyRole;
    templateId: string;
    text: string;
    purpose: string;
  }> = [];

  for (const plan of REPLY_CHAIN_PLAN) {
    try {
      const r = await createReplyJob(parentJobId, parentCaption, plan, base);
      out.push({
        jobId: r.job.id,
        afterSeconds: plan.afterSeconds,
        role: plan.role,
        templateId: r.templateId,
        text: r.text,
        purpose: r.purpose,
      });
    } catch (e) {
      // ⚠️ 單則回覆建立失敗不該讓主貼失敗 —— 只記錄並繼續
      console.error(
        `[reply-chain] 建立回覆失敗（+${plan.afterSeconds}s, job ${parentJobId}）: ${String(e)}`
      );
    }
  }

  return out;
}
