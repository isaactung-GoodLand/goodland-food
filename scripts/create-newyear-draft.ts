/**
 * 建立 2027/1/1 新年貼文草稿 + 補回覆鏈
 *
 * ⚠️ 只寫 draft，永遠不發布。發布必須經 Isaac 在後台 approve。
 *
 * 三件事：
 *   1. 補 #3031 的回覆鏈（它 2026-12-26 07:15 建立時，回覆鏈功能還沒寫）
 *   2. 建立 1/1 新年貼文草稿（用全家福產品照 img_c73f5071dc2b.jpg）
 *   3. 新年貼文的回覆鏈
 *
 * 用法：npx tsx scripts/create-newyear-draft.ts
 */

import { readFileSync, existsSync } from 'node:fs';
import { createDraft, ensurePublishTable } from '@/lib/social/queue';
import { createReplyChain } from '@/lib/social/reply-chain';

const CONTENT_POOL =
  process.env.THREADS_CONTENT_POOL ??
  '/home/ihermes/.hermes/profiles/secretary/workspace/threads-content-pool.json';

/** 全家福產品照（Isaac 2026-12-26 指定的圖） */
const FAMILY_PHOTO =
  '/home/ihermes/.hermes/profiles/secretary/cache/images/img_c73f5071dc2b.jpg';

/** 圖片素材部署後的公開網址（gf-src/public/threads/） */
const FAMILY_PHOTO_URL =
  'https://goodland-food.vercel.app/threads/family_products_2027.jpg';

const DRAFT_MARKER = '[TH]';

/** LINE 短連結尾巴（Isaac 2026-12-26 指示：每段文案最後都要加） */
const LINE_CTA = '\n\n加LINE了解更多：https://lin.ee/hGCeV0A';

function resolveThreadsId(): string | null {
  for (const key of ['META_THREADS_ID', 'THREADS_USER_ID']) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

async function main() {
  const threadsId = resolveThreadsId();
  if (!threadsId) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: '缺少 META_THREADS_ID / THREADS_USER_ID' }) + '\n'
    );
    process.exitCode = 1;
    return;
  }

  const { pool: dbPool } = await import('@/lib/db');
  await ensurePublishTable();

  const created: Array<Record<string, unknown>> = [];

  // ── 1. 補 #3031 的回覆鏈 ──
  {
    const { rows } = await dbPool.query(
      `SELECT id, caption FROM social_publish_jobs
        WHERE id = $1 AND status = 'published'`,
      [3031]
    );
    if (rows.length === 0) {
      created.push({ step: 'reply_chain_3031', skipped: '找不到 #3031 或不是 published' });
    } else {
      const existing = await dbPool.query(
        `SELECT id FROM social_publish_jobs WHERE reply_to_job_id = $1`,
        [3031]
      );
      if (existing.rows.length > 0) {
        created.push({
          step: 'reply_chain_3031',
          skipped: `已有 ${existing.rows.length} 則回覆`,
        });
      } else {
        const parent = rows[0] as { id: number; caption: string };
        const clean = parent.caption.replace(/^\[TH\]\s*/, '');
        const replies = await createReplyChain(parent.id, clean, {
          platform: 'threads',
          target_account_id: threadsId,
          media_url: null,
          media_path: null,
        });
        created.push({
          step: 'reply_chain_3031',
          parent: parent.id,
          replies: replies.map((r) => ({
            id: r.jobId,
            afterSeconds: r.afterSeconds,
            role: r.role,
            chars: r.text.length,
          })),
        });
      }
    }
  }

  // ── 2. 建立 1/1 新年貼文草稿 ──
  const caption = `新的一年，願你手裡那杯，就是想喝的那一杯。

過年最暖的，不是年夜飯，是有人替你留了一杯茶。

三點三從茶葉開始，把一整年的功夫都放進去：
拼配好的茶底、對得剛好的淡奶、還有那台把味道煮穩的機器。

願你 2027 年，
喝茶有底，做人有味，
回頭時，身邊都還有人。

羊年，平安喜樂。` + LINE_CTA;

  const { rows: dup } = await dbPool.query(
    `SELECT id FROM social_publish_jobs WHERE caption = $1 LIMIT 1`,
    [`${DRAFT_MARKER} ${caption}`]
  );
  if (dup.length > 0) {
    created.push({ step: 'newyear_draft', skipped: `已存在草稿 #${dup[0].id}` });
  } else {
    const job = await createDraft({
      platform: 'threads',
      target_account_id: threadsId,
      media_url: FAMILY_PHOTO_URL,
      media_path: null,
      media_urls: [FAMILY_PHOTO_URL],
      qr_code_url: null,
      content_type: 'culture',
      caption: `${DRAFT_MARKER} ${caption}`,
    });

    // 排定：2027-01-01 09:00 台北時間（過年當天早上）
    const when = new Date('2027-01-01T09:00:00+08:00');
    await dbPool.query(
      `UPDATE social_publish_jobs SET scheduled_for = $2, updated_at = NOW() WHERE id = $1`,
      [job.id, when.toISOString()]
    );

    created.push({
      step: 'newyear_draft',
      id: job.id,
      scheduled_for: when.toISOString(),
      caption_chars: `${DRAFT_MARKER} ${caption}`.length,
      media: FAMILY_PHOTO_URL,
    });

    // ── 3. 新年貼文的回覆鏈 ──
    const replies = await createReplyChain(job.id, caption, {
      platform: 'threads',
      target_account_id: threadsId,
      media_url: FAMILY_PHOTO_URL,
      media_path: null,
    });
    created.push({
      step: 'newyear_reply_chain',
      parent: job.id,
      replies: replies.map((r) => ({
        id: r.jobId,
        afterSeconds: r.afterSeconds,
        role: r.role,
        chars: r.text.length,
      })),
    });
  }

  process.stdout.write(JSON.stringify({ ok: true, created }, null, 2) + '\n');
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e) }) + '\n');
  process.exitCode = 1;
});
