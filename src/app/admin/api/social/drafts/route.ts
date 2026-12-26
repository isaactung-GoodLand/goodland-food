/**
 * 社群發布草稿清單 API（後台用）
 *
 * 路由：GET /admin/api/social/drafts
 *
 * 只回傳 draft / rejected 的草稿 —— 這些是等待人工裁決的。
 * 已 approved/published 的不在這裡（那是排程在處理的）。
 *
 * ⭐ 2026-12-26：加入 media_urls（多圖輪播）、qr_code_url、content_type。
 * ⭐ 2026-12-26：加入 caption_bytes（實際會發出去的位元組數）。
 */

import { NextRequest } from 'next/server';
import { listJobs } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { THREADS_TEXT_LIMIT } from '@/lib/social/publish-threads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 排程冪等 marker（內部標記，顯示時要剝掉）。 */
const DRAFT_MARKER = '[TH]';

/** 剝掉 marker 後的位元組數（= 實際會發出去的量）。 */
function captionBytes(caption: string): number {
  const stripped = caption.startsWith(DRAFT_MARKER)
    ? caption.slice(DRAFT_MARKER.length).replace(/^\s+/, '')
    : caption;
  return Buffer.byteLength(stripped, 'utf8');
}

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
      /** 實際會發出去的位元組數（已剝掉排程 marker） */
      caption_bytes: captionBytes(j.caption ?? ''),
      /** 該平台的文字上限（bytes），0 = 不限 */
      text_limit: j.platform === 'threads' ? THREADS_TEXT_LIMIT : 2200,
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
        over_limit: jobs.filter(
          (j) => j.text_limit > 0 && j.caption_bytes > j.text_limit
        ).length,
      },
    });
  } catch (e) {
    console.error(`[admin/api/social/drafts] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
