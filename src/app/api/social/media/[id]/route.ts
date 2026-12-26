/**
 * 社群素材出圖（公開 route）
 *
 * 路由:GET /api/social/media/<id>
 *
 * ⚠️ 這支是**公開**的（沒有 admin session 檢查）——
 *    因為 Meta 端要自己去抓圖，網址必須公開可存取。
 *    安全邊界靠「只收白名單圖片型別 + nosniff + 用 id 不用檔名」守住。
 *
 * 見 src/lib/social/media-assets.ts 的說明。
 */

import { NextRequest } from 'next/server';
import {
  ALLOWED_IMAGE_MIME,
  ALLOWED_VIDEO_MIME,
  getMediaAsset,
} from '@/lib/social/media-assets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: idStr } = await params;
  const id = Number.parseInt(idStr, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return new Response('not found', { status: 404 });
  }

  try {
    const asset = await getMediaAsset(id);
    if (!asset) {
      return new Response('not found', { status: 404 });
    }

    // 🔴 縱深防禦：就算 DB 裡的 mime_type 被塞了奇怪的東西，也不外送。
    //    白名單只有圖片（jpeg/png/webp/gif）與影片（mp4）。
    const isAllowed =
      ALLOWED_IMAGE_MIME.includes(asset.mimeType as never) ||
      ALLOWED_VIDEO_MIME.includes(asset.mimeType as never);
    if (!isAllowed) {
      return new Response('not found', { status: 404 });
    }

    return new Response(new Uint8Array(asset.data), {
      status: 200,
      headers: {
        'Content-Type': asset.mimeType,
        // 🔴 就算內容被偽裝成 HTML，瀏覽器也不會當成網頁執行
        'X-Content-Type-Options': 'nosniff',
        // 內容不會變（素材是 immutable 的）→ 長期快取
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': String(asset.data.length),
      },
    });
  } catch (e) {
    console.error(`[social/media] 讀取素材 ${id} 失敗: ${String(e)}`);
    return new Response('error', { status: 500 });
  }
}
