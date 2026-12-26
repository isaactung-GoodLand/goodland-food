/**
 * 建立兩則產品篇草稿（p-6 白色清香 / p-7 藍色濃香）
 *
 * ⚠️ 只寫 draft，永遠不發布。發布必須經 Isaac 在後台 approve。
 *
 * 為什麼不直接跑 threads-daily-schedule.ts：
 *   1. 那支腳本會用 dayIndex 輪替挑選 → 不保證挑到 p-6 / p-7
 *   2. 跑排程前會先判斷「今天是否已排滿 3 則」→ 已滿就不會建
 *   → 直接用內容池的 caption 建立可控、可重複的草稿。
 *
 * 用法：npx tsx scripts/create-product-drafts-microwave.ts
 */

import { readFileSync } from 'node:fs';
import { createDraft, ensurePublishTable } from '@/lib/social/queue';

const CONTENT_POOL =
  process.env.THREADS_CONTENT_POOL ??
  '/home/ihermes/.hermes/profiles/secretary/workspace/threads-content-pool.json';

const DRAFT_MARKER = '[TH]';
const WANT_IDS = ['p-6', 'p-7'];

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
      JSON.stringify({ ok: false, error: '缺少 META_THREADS_ID / THREADS_USER_ID' }) +
        '\n'
    );
    process.exitCode = 1;
    return;
  }

  const pool = JSON.parse(readFileSync(CONTENT_POOL, 'utf-8')) as {
    items?: Array<Record<string, unknown>>;
  };
  const items = pool.items ?? [];

  await ensurePublishTable();

  const created: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];

  for (const id of WANT_IDS) {
    const item = items.find((i) => i.id === id);
    if (!item) {
      skipped.push({ id, reason: '內容池找不到這筆' });
      continue;
    }

    // ⭐ 冪等：同一則 caption 已經有草稿就不重建
    const caption = `${DRAFT_MARKER} ${String(item.caption ?? '')}`;
    const { rows: existing } = await (
      await import('@/lib/db')
    ).pool.query(
      `SELECT id FROM social_publish_jobs
        WHERE caption = $1 AND status IN ('draft','approved','needs_review')
        LIMIT 1`,
      [caption]
    );
    if (existing.length > 0) {
      skipped.push({ id, reason: `已存在草稿 #${existing[0].id}` });
      continue;
    }

    const mediaUrls = Array.isArray(item.media_urls)
      ? (item.media_urls as string[])
      : null;

    const job = await createDraft({
      platform: 'threads',
      target_account_id: threadsId,
      media_url: (item.media_url as string | null) ?? mediaUrls?.[0] ?? null,
      media_path: (item.media_path as string | null) ?? null,
      media_urls: mediaUrls,
      qr_code_url: (item.qr_code_url as string | null) ?? null,
      content_type: (item.content_type as string) ?? 'product',
      caption,
    });

    // 排程時間：內容池的 scheduled_time（本地時區）
    const raw = String(item.scheduled_time ?? '').trim();
    const m = raw.match(/^(\d{1,2}):(\d{2})$/);
    let when: Date | null = null;
    if (m) {
      when = new Date();
      when.setHours(Number(m[1]), Number(m[2]), 0, 0);
      // 今天該時段若已過 → 順延到明天
      if (when.getTime() <= Date.now()) {
        when.setDate(when.getDate() + 1);
      }
      const { pool: dbPool } = await import('@/lib/db');
      await dbPool.query(
        `UPDATE social_publish_jobs
            SET scheduled_for = $2, updated_at = NOW()
          WHERE id = $1`,
        [job.id, when.toISOString()]
      );
    }

    created.push({
      id: job.id,
      item: id,
      slug: item.slug,
      scheduled_for: when ? when.toISOString() : null,
      media_urls: job.media_urls,
      caption_chars: caption.length,
    });
  }

  process.stdout.write(
    JSON.stringify({ ok: true, created, skipped }, null, 2) + '\n'
  );
}

main().catch((e) => {
  process.stdout.write(
    JSON.stringify({ ok: false, error: String(e) }) + '\n'
  );
  process.exitCode = 1;
});
