/**
 * 🔴 2026-12-28：驗證修好的 verifyPublishedPost() 對 3 筆「被誤判」的貼文
 *
 * 背景：舊版用 `?ids=` + `Array.isArray(children)` → 輪播一律算成 1 張
 *      → 3 筆**實際成功發布**的輪播貼文被轉成 needs_review，且 content_id 被清掉
 *      → 這 3 筆永遠拿不到自回覆。
 *
 * 這支腳本用**修好的** verifyPublishedPost() 對實際 platform id 跑一次
 * → 證明修法有效，再進行資料修復。
 *
 * 用法：npx tsx scripts/verify-fixed-check.ts
 */

import { verifyPublishedPost } from '@/lib/social/verify-published-post';
import { pool } from '@/lib/db';
import { readFileSync } from 'node:fs';

function envVal(key: string): string | null {
  for (const line of readFileSync(
    '/home/ihermes/goodland-food/secrets/social.env',
    'utf8'
  ).split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const [k, ...rest] = t.split('=');
    if (k.trim() === key) return rest.join('=').trim().replace(/^["']|["']$/g, '');
  }
  return null;
}

const THREADS_USER_ID = envVal('THREADS_USER_ID') ?? '';
const TOKEN = envVal('THREADS_ACCESS_TOKEN') ?? '';

/** jobId → platform content id（人工比對 caption 前綴 + timestamp 確認過） */
const CASES: Array<{ jobId: number; platformId: string; expected: number }> = [
  { jobId: 3032, platformId: '18195553699409458', expected: 4 },
  { jobId: 3033, platformId: '18120593960604264', expected: 3 },
  { jobId: 3968, platformId: '17989188710901456', expected: 2 },
];

async function main() {
  const out: Array<Record<string, unknown>> = [];

  for (const c of CASES) {
    const { rows } = await pool.query(
      `SELECT caption FROM social_publish_jobs WHERE id = $1`,
      [c.jobId]
    );
    const caption = String(rows[0]?.caption ?? '').replace(/^\[TH\]\s*/, '');

    const check = await verifyPublishedPost({
      threadsUserId: THREADS_USER_ID,
      token: TOKEN,
      contentId: c.platformId,
      expectedMediaCount: c.expected,
      expectedMediaType: 'CAROUSEL_ALBUM',
      expectedTextPrefix: caption,
    });

    out.push({
      jobId: c.jobId,
      platformId: c.platformId,
      ok: check.ok,
      actualMediaType: check.actualMediaType,
      actualMediaCount: check.actualMediaCount,
      problems: check.problems,
      permalink: check.permalink,
    });
  }

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

main().catch((e) => {
  process.stderr.write(
    JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }) +
      '\n'
  );
  process.exit(1);
});
