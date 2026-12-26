/**
 * 社群素材上傳（後台用）
 *
 * 路由:POST /admin/api/social/upload
 *
 * body:multipart/form-data
 *   - file:圖片檔（單檔）
 *
 * 回傳:{ ok, id, url, mime_type, size_bytes }
 *
 * ⚠️ 這裡**不會**發布任何東西，只把圖片存進素材表並給出公開網址。
 *    草稿要另外呼叫 PATCH /api/social/publish/<id> 才會換掉配圖。
 */

import { NextRequest } from 'next/server';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import {
  ALLOWED_IMAGE_MIME,
  ALLOWED_VIDEO_MIME,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  mediaAssetUrl,
  mimeFromFilename,
  saveMediaAsset,
} from '@/lib/social/media-assets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: '請求格式無效（需要 multipart/form-data）' }, { status: 400 });
  }

  const file = form.get('file');
  if (!file || typeof file === 'string') {
    return Response.json({ error: '缺少檔案（欄位名稱：file）' }, { status: 400 });
  }

  const filename =
    file.name && file.name.trim() ? file.name.trim().slice(0, 200) : 'upload';

  // 先用副檔名推測型別（fallback），真正的判定在 sniffMediaType()
  const declaredMime = file.type || mimeFromFilename(filename) || '';

  // ⭐ 2026-12-26：影片也可以上傳（Isaac 要能替換／刪除影片）
  const isVideo = ALLOWED_VIDEO_MIME.includes(declaredMime as never);
  const isImage = ALLOWED_IMAGE_MIME.includes(declaredMime as never);

  if (declaredMime && !isVideo && !isImage) {
    return Response.json(
      {
        error: `只接受圖片（jpg/png/webp/gif）或影片（mp4）檔（收到 ${declaredMime}）`,
      },
      { status: 400 }
    );
  }

  const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (file.size > maxBytes) {
    return Response.json(
      {
        error: isVideo
          ? `影片超過 ${Math.floor(MAX_VIDEO_BYTES / 1024 / 1024)}MB 上限`
          : `圖片超過 ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限（Threads 限制 8MB）`,
      },
      { status: 400 }
    );
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(await file.arrayBuffer());
  } catch {
    return Response.json({ error: '讀取檔案失敗' }, { status: 400 });
  }

  try {
    const saved = await saveMediaAsset({
      filename,
      // 實際型別由 sniff 決定，這裡傳一個合法值即可
      mimeType: isVideo ? 'video/mp4' : 'image/jpeg',
      data: buf,
    });

    return Response.json({
      ok: true,
      id: saved.id,
      url: mediaAssetUrl(saved.id),
      mime_type: saved.mimeType,
      size_bytes: saved.sizeBytes,
      filename: saved.filename,
    });
  } catch (e) {
    console.error(`[admin/api/social/upload] 上傳失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 400 });
  }
}
