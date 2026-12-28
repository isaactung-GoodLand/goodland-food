/**
 * 🔴 2026-12-28：讓「已核准／已發布」的主貼，其自回覆也進入 approved
 *
 * 為什麼需要這支
 * --------------
 * backfill（`backfill-reply-chains.ts`）只建 **draft** 回覆（紅線：只建草稿）。
 * 但 DB 裡有一批主貼**早就被 Isaac 核准了**（status='approved'，隨時會被 dispatcher 送出），
 * 而它們的回覆鏈是 backfill 剛建的 **draft** → 回覆永遠不會被 `claimDue` 取走
 * → **主貼發出去時底下沒有任何自回覆** → 正是 Isaac 回報的那個現象。
 *
 * → 這支把「主貼已核准 → 回覆鏈也核准」補上，走**和審核台同一條程式路徑**
 *   （`ensureAndApproveReplyChain()`）→ 不是手寫 SQL 改狀態。
 *
 * ⚠️ 為什麼這樣不算越權
 *   - 主貼已經是 Isaac 親手核准的 → 核准時本來就會「連帶核准回覆鏈」
 *     （`approveWithReplies()` 的既有行為）
 *   - 這支只是把「當初因為 bug 沒連帶核准」的部分補回來
 *   - 只處理 status='approved' 的主貼 → dispatcher 只會送出已核准的
 *   - 主貼是 'published' 的 → 回覆會因 delay 已過而立刻到期（符合原意）
 *
 * 用法：
 *   npx tsx scripts/approve-reply-chains-for-approved-posts.ts --dry-run
 *   npx tsx scripts/approve-reply-chains-for-approved-posts.ts
 */

import { ensurePublishTable } from '@/lib/social/queue';
import { ensureAndApproveReplyChain } from '@/lib/social/queue';
import { pool } from '@/lib/db';

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  await ensurePublishTable();

  // 主貼（reply_to_job_id IS NULL）且 status 是 approved / published
  // 且它的回覆鏈有 draft（還沒被核准）
  const { rows } = await pool.query(
    `SELECT m.id, m.platform, m.status AS main_status,
            (SELECT count(*) FROM social_publish_jobs r
              WHERE r.reply_to_job_id = m.id) AS total_replies,
            (SELECT count(*) FROM social_publish_jobs r
              WHERE r.reply_to_job_id = m.id AND r.status = 'draft') AS draft_replies,
            (SELECT count(*) FROM social_publish_jobs r
              WHERE r.reply_to_job_id = m.id AND r.status = 'approved') AS approved_replies
       FROM social_publish_jobs m
      WHERE m.reply_to_job_id IS NULL
        AND m.status IN ('approved', 'published')
        AND EXISTS (
          SELECT 1 FROM social_publish_jobs r
           WHERE r.reply_to_job_id = m.id AND r.status = 'draft'
        )
      ORDER BY m.id`
  );

  process.stdout.write(
    JSON.stringify(
      {
        mode: DRY_RUN ? 'dry-run' : 'apply',
        candidates: rows.length,
        plan: rows.map((r) => ({
          mainId: Number(r.id),
          platform: String(r.platform),
          mainStatus: String(r.main_status),
          totalReplies: Number(r.total_replies),
          draftReplies: Number(r.draft_replies),
          approvedReplies: Number(r.approved_replies),
        })),
      },
      null,
      2
    ) + '\n'
  );

  if (DRY_RUN || rows.length === 0) return;

  const approved: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];

  for (const r of rows) {
    try {
      const replyIds = await ensureAndApproveReplyChain(Number(r.id));
      approved.push({
        mainId: Number(r.id),
        platform: String(r.platform),
        approvedReplyIds: replyIds,
      });
    } catch (e) {
      failed.push({
        mainId: Number(r.id),
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // 驗證：還有沒有 draft 回覆掛在已核准/已發布的主貼上
  const { rows: leftover } = await pool.query(
    `SELECT m.id, m.status AS main_status, count(r.id) AS draft_replies
       FROM social_publish_jobs m
       JOIN social_publish_jobs r ON r.reply_to_job_id = m.id AND r.status = 'draft'
      WHERE m.reply_to_job_id IS NULL AND m.status IN ('approved','published')
      GROUP BY m.id, m.status
      ORDER BY m.id`
  );

  process.stdout.write(
    JSON.stringify(
      {
        mode: 'apply',
        approved_count: approved.length,
        failed_count: failed.length,
        approved,
        failed,
        leftover_draft_on_approved_posts: leftover.map((l) => ({
          mainId: Number(l.id),
          mainStatus: String(l.main_status),
          draftReplies: Number(l.draft_replies),
        })),
      },
      null,
      2
    ) + '\n'
  );
}

main().catch((e) => {
  process.stderr.write(
    JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }) +
      '\n'
  );
  process.exit(1);
});
