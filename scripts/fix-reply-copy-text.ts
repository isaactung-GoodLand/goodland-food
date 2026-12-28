/**
 * 🔴 2026-12-28：重算既有自回覆草稿的文案（修正破碎中文）
 *
 * 為什麼需要這支
 * --------------
 * `deriveTopic()` 舊版是「取主貼第一句的最後 6 個字」→ 會切出破碎片語：
 *   「一壺的成本要算三件事 —— 你算過一杯的真實成本嗎？」
 *     → 「的真實成本嗎」→ 套進模板變成「**的**真實成本嗎這件事我學到的是」
 *   「茉莉綠茶｜400g 茶包，商用營業用」
 *     → 「，商用營業用」→ 「**，商用營業用**裡面」
 *   「冰室變茶餐廳，變的是名字還是客人？」→「名字還是客人這件事我後來想通」
 *
 * → reply-copy.ts 已修正（顯式主題清單 + 安全備用字樣）
 * → 但**已建立**的回覆草稿裡存的還是舊文案 → 要重算。
 *
 * ⚠️ 只改**文字**，不動狀態、不動媒體、不動時間。
 *    - 只處理 status='draft' 的回覆（已核准／已發布的不動）
 *    - 用 queue.updateDraft() → 會走資料層的規則（marker 保留、簽章重算…）
 *
 * ⚠️ seed 要跟建立時**完全一致**（reply-chain.ts 用的是
 *    `parentJobId + plan.afterSeconds`）→ 否則模板會換一篇 → 內容會變。
 *
 * 用法：
 *   npx tsx scripts/fix-reply-copy-text.ts --dry-run
 *   npx tsx scripts/fix-reply-copy-text.ts
 */

import { ensurePublishTable, updateDraft } from '@/lib/social/queue';
import { buildReplyText } from '@/lib/social/reply-copy';
import { pool } from '@/lib/db';

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  await ensurePublishTable();

  const { rows } = await pool.query(
    `SELECT r.id, r.caption, r.reply_style, r.reply_after_seconds,
            r.reply_to_job_id, m.caption AS parent_caption
       FROM social_publish_jobs r
       JOIN social_publish_jobs m ON m.id = r.reply_to_job_id
      WHERE r.reply_to_job_id IS NOT NULL
        AND r.status = 'draft'
      ORDER BY r.id`
  );

  const changed: Array<{
    id: number;
    parent: number;
    templateId: string;
    oldLine: string;
    newLine: string;
  }> = [];

  for (const r of rows) {
    const role = r.reply_style === 'reflect' ? 'reflect' : 'supplement';
    const parentCaption = String(r.parent_caption ?? '').replace(
      /^\[TH\]\s*/,
      ''
    );
    // ⚠️ seed 要跟建立時一致：reply-chain.ts 用 parentJobId + afterSeconds
    const seed = Number(r.reply_to_job_id) + Number(r.reply_after_seconds ?? 0);
    const { text, templateId } = buildReplyText(parentCaption, role, seed);

    const oldCaption = String(r.caption ?? '');
    if (oldCaption === text) continue;

    const lines = (s: string) => s.split('\n').filter(Boolean);
    const oldTopicLine = lines(oldCaption).find((l) => l.includes('這件事')) ?? '';
    const newTopicLine = lines(text).find((l) => l.includes('這件事')) ?? '';

    changed.push({
      id: Number(r.id),
      parent: Number(r.reply_to_job_id),
      templateId,
      oldLine: oldTopicLine,
      newLine: newTopicLine,
    });
  }

  process.stdout.write(
    JSON.stringify(
      {
        mode: DRY_RUN ? 'dry-run' : 'apply',
        total_draft_replies: rows.length,
        will_change: changed.length,
        sample: changed.slice(0, 6),
      },
      null,
      2
    ) + '\n'
  );

  if (DRY_RUN || changed.length === 0) return;

  const fixed: number[] = [];
  const failed: Array<Record<string, unknown>> = [];

  for (const c of changed) {
    try {
      const r = rows.find((x) => Number(x.id) === c.id)!;
      const role = r.reply_style === 'reflect' ? 'reflect' : 'supplement';
      const parentCaption = String(r.parent_caption ?? '').replace(
        /^\[TH\]\s*/,
        ''
      );
      const seed =
        Number(r.reply_to_job_id) + Number(r.reply_after_seconds ?? 0);
      const { text } = buildReplyText(parentCaption, role, seed);

      await updateDraft(c.id, { caption: text });
      fixed.push(c.id);
    } catch (e) {
      failed.push({
        id: c.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  process.stdout.write(
    JSON.stringify(
      {
        mode: 'apply',
        fixed_count: fixed.length,
        failed_count: failed.length,
        fixed_ids: fixed,
        failed,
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
