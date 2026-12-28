/**
 * 軟關閉一筆素材
 *
 * 路由：DELETE /admin/api/social/media/<id>
 *
 * ⭐ 2026-12-28 Isaac：「清掉 probe.mp4」
 *
 * 為什麼需要
 * ----------
 * 素材表 `social_media_assets` 原本是 **INSERT-only**（沒有任何移除機制）
 * → 測試殘留、誤上傳的素材會永遠留在素材庫裡干擾選圖。
 *
 * ⚠️ 甘田紅線：**一律 UPDATE + soft-close，禁止 DELETE**
 *    → 這支 route 只做 UPDATE（加 disabled_at / disabled_reason），資料本體保留。
 *    → 用 HTTP DELETE 動詞只是表達「從素材庫拿掉」，實際不刪資料。
 *
 * ⚠️ 仍被未發布草稿引用的素材 → 拒絕（400）
 *    → 避免靜默弄壞別的草稿（那些草稿的媒體網址會 404）。
 *
 * body（選填）：{ reason?: string }
 */

import { NextRequest } from 'next/server';
import { disableMediaAsset } from '@/lib/social/media-assets';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id: idStr } = await params;
  const id = Number.parseInt(idStr, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return Response.json({ error: 'invalid id' }, { status: 400 });
  }

  let reason = '審核台手動移除';
  try {
    const body = (await request.json()) as { reason?: string };
    if (typeof body.reason === 'string' && body.reason.trim()) {
      reason = body.reason.trim();
    }
  } catch {
    // 沒有 body → 用預設原因
  }

  try {
    const result = await disableMediaAsset(id, reason);
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 409 });
    }
    return Response.json({ ok: true, id, reason });
  } catch (e) {
    console.error(`[social/media] 軟關閉素材 ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
