/**
 * 清理 Threads 佇列的過期／測試殘留草稿（軟關閉，只 UPDATE 不 DELETE）
 *
 * 背景：
 *  - 11 筆 status='needs_review' 是 caption='測試佔位 target' 的測試殘留
 *  - 4 筆 #2151~2154 是 v4 內容池建立的舊草稿，排定時間已過期（08:00/08:02/08:30）
 *    → validateForApproval() 會擋（排定時間不得早於當下），等於死草稿
 *  - 內容池已升級到 v5（文化篇 8 則 + 產品篇 5 則），明天 07:00 排程會用 v5 重建
 *
 * 紅線：只做 UPDATE（soft-close），不 DELETE。
 */
import { pool } from '@/lib/db';

const TEST_CAPTION = '測試佔位 target';
const OLD_POOL_IDS = [2151, 2152, 2153, 2154];

async function main() {
  // ── 1. 測試殘留：needs_review + 測試佔位文案 ──
  const r1 = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'rejected',
            last_error = $2,
            retryable = FALSE,
            updated_at = NOW()
      WHERE status = 'needs_review'
        AND caption = $1
      RETURNING id`,
    [TEST_CAPTION, 'test_placeholder_cleanup_2026-12-26']
  );
  console.log(`測試殘留軟關閉：${r1.rows.length} 筆 → ${r1.rows.map((r) => r.id).join(', ')}`);

  // ── 2. v4 舊草稿（排定時間已過期 + 已被 v5 內容池取代）──
  const r2 = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'rejected',
            last_error = $2,
            retryable = FALSE,
            updated_at = NOW()
      WHERE id = ANY($1::int[])
        AND status IN ('draft', 'needs_review', 'approved')
      RETURNING id`,
    [OLD_POOL_IDS, 'superseded_by_content_pool_v5_2026-12-26']
  );
  console.log(`v4 舊草稿軟關閉：${r2.rows.length} 筆 → ${r2.rows.map((r) => r.id).join(', ')}`);

  // ── 3. 驗證：沒有任何 approved / published 被動到 ──
  const r3 = await pool.query(
    `SELECT status, count(*)::int AS n FROM social_publish_jobs GROUP BY status ORDER BY n DESC`
  );
  console.log('=== 狀態統計 ===');
  for (const row of r3.rows) console.log(' ', row.status, row.n);

  const r4 = await pool.query(
    `SELECT count(*)::int AS n FROM social_publish_jobs WHERE status = 'published'`
  );
  console.log('published 總數（應為 0）:', r4.rows[0].n);

  await pool.end();
}

main().catch((e) => {
  console.error('失敗:', e.message);
  process.exit(1);
});
