/**
 * 內容群組媒體編輯 API — 三平台配圖一次改
 *
 * 路由：PATCH /api/social/publish/group/<groupId>/media
 *
 * ⭐ 2026-12-28 Isaac：「貼文沒法加圖片/影片」
 *
 * 為什麼需要
 * ----------
 * 審核台的**群組卡片**（三平台勾選那張）原本完全沒有媒體編輯 UI
 * → Isaac 在群組模式下沒辦法加圖／換圖／刪圖。
 * → 單篇卡片有「+ 新增配圖 / 🗂 從素材庫選 / 上傳影片 / 儲存修改」，
 *   群組卡片一個都沒有 → 48 筆待處理草稿裡 29 筆在群組裡 → 全部卡住。
 *
 * body：
 *   {
 *     media_urls?: string[],        // 配圖清單（順序 = 輪播順序，不含 QR）
 *     qr_code_url?: string | null,  // QR（null = 刪除）
 *     media_url?: string | null,    // 影片（null + remove = 刪除影片）
 *     remove_media_url?: boolean
 *   }
 *
 * ⚠️ 安全閘門（與單筆 PATCH 一致）：
 *   - 只改 draft / rejected 的 job（已核准的可能已被送出去）
 *   - 回覆鏈不參與（自回覆一律純文字）
 *   - 影片網址不能當配圖（400）
 *   - 配圖網址必須是公開 https URL（Meta 端要自己去抓）
 *   - 這裡**不會**發布任何東西 → 改完還是要另外 approve
 */

import { NextRequest } from 'next/server';
import { isVideoUrl, updateGroupMedia } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 配圖網址必須是公開可抓的 https URL（Meta 端自己去抓）。 */
function isPublicHttpsUrl(u: string): boolean {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ groupId: string }> }
) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { groupId } = await params;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  // ── 驗證配圖 ──
  const hasMediaUrls = Array.isArray(body.media_urls);
  const hasQr = 'qr_code_url' in body;
  const hasMediaUrl =
    typeof body.media_url === 'string' || body.media_url === null;
  const removeMediaUrl = body.remove_media_url === true;

  if (!hasMediaUrls && !hasQr && !hasMediaUrl && !removeMediaUrl) {
    return Response.json({ error: '沒有要更新的欄位' }, { status: 400 });
  }

  if (hasMediaUrls) {
    const urls = (body.media_urls as string[]).filter(
      (u): u is string => typeof u === 'string' && u.trim() !== ''
    );
    for (const u of urls) {
      if (!isPublicHttpsUrl(u)) {
        return Response.json(
          { error: `配圖網址必須是公開 https URL：${u}` },
          { status: 400 }
        );
      }
      // 🔴 影片不能當配圖（Threads 輪播只吃圖片）
      if (isVideoUrl(u)) {
        return Response.json(
          { error: `配圖不能是影片（輪播只吃圖片）：${u}` },
          { status: 400 }
        );
      }
    }
  }

  if (hasQr && typeof body.qr_code_url === 'string') {
    if (!isPublicHttpsUrl(body.qr_code_url)) {
      return Response.json(
        { error: `QR Code 網址必須是公開 https URL：${body.qr_code_url}` },
        { status: 400 }
      );
    }
  }

  if (typeof body.media_url === 'string' && body.media_url) {
    if (!isPublicHttpsUrl(body.media_url)) {
      return Response.json(
        { error: `媒體網址必須是公開 https URL：${body.media_url}` },
        { status: 400 }
      );
    }
  }

  try {
    const input: Parameters<typeof updateGroupMedia>[1] = {};
    if (hasMediaUrls) input.media_urls = body.media_urls as string[];
    if (hasQr) input.qr_code_url = body.qr_code_url as string | null;
    if (typeof body.media_url === 'string') input.media_url = body.media_url;
    if (removeMediaUrl) input.remove_media_url = true;

    const result = await updateGroupMedia(groupId, input);

    const failed = result.results.filter((r) => !r.ok);
    return Response.json({
      ok: failed.length === 0,
      updated: result.updated,
      skipped: result.skipped,
      results: result.results,
      ...(failed.length > 0
        ? {
            error: failed
              .map((f) => `#${f.id} ${f.platform}: ${f.reason ?? '失敗'}`)
              .join('；'),
          }
        : {}),
    });
  } catch (e) {
    console.error(
      `[social/publish] group media ${groupId} 失敗: ${String(e)}`
    );
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
