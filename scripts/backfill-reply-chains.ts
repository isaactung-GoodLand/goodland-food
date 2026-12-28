/**
 * 🔴 2026-12-28：回覆鏈 backfill — 補建「沒有自回覆」的主貼
 *
 * 為什麼需要這支
 * --------------
 * Isaac：「4 分鐘並沒有第一則回覆」→「那 30 分鐘內的呢」
 *
 * 實測根因：`createReplyChain()` 只在**建立草稿當下**跑，沒有 backfill。
 * 12-26 建的那批群組草稿（30 筆）是「還沒接上回覆鏈」的第一版程式建的
 * → 永遠沒有回覆鏈 → 主貼發出去了也沒有任何自回覆。
 *
 * 實測數據（2026-12-28）：46 筆 draft/approved/published 主貼裡
 *   只有 1 筆（#3971）有回覆鏈。
 *
 * ⚠️ 本腳本**只建立 draft**（不發布、不核准）→ 符合甘田紅線。
 *    核准仍由 Isaac 在審核台做。
 *
 * ⚠️ 不會碰測試殘留（target_account_id 開頭是 TEST_ / PENDING_ 的）。
 *
 * 用法：
 *   npx tsx scripts/backfill-reply-chains.ts --dry-run   # 只看會補什麼
 *   npx tsx scripts/backfill-reply-chains.ts             # 真的建立 draft
 *   npx tsx scripts/backfill-reply-chains.ts --only 4730 # 只補某筆
 */

import {
  createDraft,
  ensurePublishTable,
  listJobs,
} from '@/lib/social/queue';
import { createReplyChain } from '@/lib/social/reply-chain';
import { pool } from '@/lib/db';

const DRY_RUN = process.argv.includes('--dry-run');
const ONLY_ID = (() => {
  const i = process.argv.indexOf('--only');
  if (i >= 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return null;
})();

/** 測試殘留 / 佔位 target → 不補 */
function isRealTarget(target: string): boolean {
  const t = (target ?? '').trim();
  if (!t) return false;
  if (/^(TEST_|PENDING_)/i.test(t)) return false;
  return /^\d{6,}$/.test(t);
}

async function main() {
  await ensurePublishTable();

  // 找所有「主貼」＝ reply_to_job_id IS NULL
  // 且「還沒有任何回覆鏈」＝ 沒有任何 row 的 reply_to_job_id = 它
  // 且狀態在 draft / approved / published（rejected 不補 → 那是人工退回的）
  const { rows } = await pool.query(
    `SELECT m.id, m.platform, m.target_account_id, m.caption,
            m.content_type, m.status, m.media_url, m.media_path,
            m.scheduled_for, m.published_at, m.content_group_id
       FROM social_publish_jobs m
      WHERE m.reply_to_job_id IS NULL
        AND m.status IN ('draft', 'approved', 'published')
        AND NOT EXISTS (
          SELECT 1 FROM social_publish_jobs r
           WHERE r.reply_to_job_id = m.id
        )
        ${ONLY_ID ? 'AND m.id = $1' : ''}
      ORDER BY m.id`,
    ONLY_ID ? [ONLY_ID] : []
  );

  const plan: Array<{
    id: number;
    platform: string;
    status: string;
    target: string;
    skipped?: string;
  }> = [];

  for (const m of rows) {
    const target = String(m.target_account_id ?? '');
    if (!isRealTarget(target)) {
      plan.push({
        id: Number(m.id),
        platform: String(m.platform),
        status: String(m.status),
        target,
        skipped: '測試殘留 / 佔位 target',
      });
      continue;
    }
    plan.push({
      id: Number(m.id),
      platform: String(m.platform),
      status: String(m.status),
      target,
    });
  }

  const todo = plan.filter((p) => !p.skipped);
  const skipped = plan.filter((p) => p.skipped);

  process.stdout.write(
    JSON.stringify(
      {
        mode: DRY_RUN ? 'dry-run' : 'apply',
        total_candidates: plan.length,
        will_backfill: todo.length,
        skipped: skipped.length,
        plan: plan.map((p) => ({
          id: p.id,
          platform: p.platform,
          status: p.status,
          target: p.target,
          skipped: p.skipped,
        })),
      },
      null,
      2
    ) + '\n'
  );

  if (DRY_RUN) return;
  if (todo.length === 0) return;

  const created: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];

  for (const p of todo) {
    const m = rows.find((r) => Number(r.id) === p.id)!;
    try {
      // 回覆的文案要從「主貼的乾淨文字」推導
      const clean = String(m.caption ?? '').replace(/^\[TH\]\s*/, '');

      const replies = await createReplyChain(
        Number(m.id),
        clean,
        {
          platform: m.platform as 'threads' | 'facebook' | 'instagram',
          target_account_id: String(m.target_account_id),
          media_url: null, // ⚠️ 回覆一律純文字
          media_path: null,
        }
      );

      created.push({
        parent: Number(m.id),
        platform: m.platform,
        replies: replies.map((r) => ({
          id: r.jobId,
          afterSeconds: r.afterSeconds,
          role: r.role,
          templateId: r.templateId,
          chars: r.text.length,
        })),
      });
    } catch (e) {
      failed.push({
        parent: Number(m.id),
        platform: m.platform,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  process.stdout.write(
    JSON.stringify(
      {
        mode: 'apply',
        created_count: created.length,
        failed_count: failed.length,
        created,
        failed,
        note: '全部都是 draft（未核准）→ 請到審核台核准',
      },
      null,
      2
    ) + '\n'
  );
}

main().catch((e) => {
  process.stderr.write(
    JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }) + '\n'
  );
  process.exit(1);
});
