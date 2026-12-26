/**
 * 社群發布草稿清單 API（後台用）
 *
 * 路由：GET /admin/api/social/drafts
 *
 * 只回傳 draft / rejected 的草稿 —— 這些是等待人工裁決的。
 * 已 approved/published 的不在這裡（那是排程在處理的）。
 *
 * ⭐ 2026-12-26：加入 media_urls（多圖輪播）、qr_code_url、content_type。
 */

import { NextRequest } from 'next/server';
import { listJobs } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const draft = await listJobs('draft', 100);
    const rejected = await listJobs('rejected', 100);

    // 顯示用的精簡欄位（不帶 token 之類的敏感資料 —— job 表本來就沒有）
    const jobs = [...draft, ...rejected].map((j) => ({
      id: j.id,
      platform: j.platform,
      target_account_id: j.target_account_id,
      caption: j.caption ?? '',
      media_url: j.media_url ?? null,
      media_path: j.media_path ?? null,
      /** ⭐ 多圖輪播（順序 = 輪播順序） */
      media_urls: Array.isArray(j.media_urls) ? j.media_urls : [],
      /** ⭐ 賣場 QR Code（產品篇最後一張） */
      qr_code_url: j.qr_code_url ?? null,
      /** ⭐ 'culture' | 'product' */
      content_type: j.content_type ?? 'product',
      status: j.status,
      scheduled_for: j.scheduled_for,
      created_at: j.created_at,
      last_error: j.last_error ?? null,
    }));

    return Response.json({
      ok: true,
      jobs,
      counts: {
        draft: draft.length,
        rejected: rejected.length,
        culture: jobs.filter((j) => j.content_type === 'culture').length,
        product: jobs.filter((j) => j.content_type === 'product').length,
      },
    });
  } catch (e) {
    console.error(`[admin/api/social/drafts] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
