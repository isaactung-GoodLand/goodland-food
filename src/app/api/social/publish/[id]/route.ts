/**
 * 編輯社群發布草稿
 *
 * 路由:PATCH /api/social/publish/<id>
 *
 * body:{ caption?, media_urls?, qr_code_url?, media_url? }
 *   - **只有出現在 body 的欄位才會被更新**（未出現 = 不改）
 *
 * ⚠️ 這裡**不會**發布任何東西，只改草稿內容。
 *    改完還是要另外呼叫 approve 才會進入發布佇列。
 *
 * 安全語質（與 approve 一致）：
 *   - 只有 draft / rejected 可以改（updateDraft 內部擋）
 *   - 已 approved 的不能改 → 否則「實際發出去的」會與「核准時看到的」不一致
 *   - 文字超過平台上限時擋下（Threads 500 bytes），
 *     但**不靜默截斷** —— 截掉半句話的貼文比發不出去更糟。
 */

import { NextRequest } from 'next/server';
import { buildMediaUrls, getJob, stripDraftMarker, updateDraft } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { THREADS_TEXT_LIMIT } from '@/lib/social/publish-threads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 各平台的文字上限（bytes）。 */
const PLATFORM_TEXT_LIMIT: Record<string, number> = {
  threads: THREADS_TEXT_LIMIT, // 500 bytes（UTF-8）
  instagram: 2200,
  facebook: 63206,
};

/** 網址必須是公開可抓的 https URL（Meta 端自己去抓）。 */
function isPublicHttpsUrl(u: string): boolean {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 這個網址是不是影片。
 *
 * ⚠️ Isaac 的要求：「如果是影片就不要用」→ 影片不能當配圖。
 *    理由：Threads 輪播只吃圖片；Facebook 短影音草稿的媒體本身就是影片，
 *    把它當「配圖」會讓 `<img>` 永遠載不進（畫面留空白）。
 */
function isVideoUrl(u: string): boolean {
  return /\.(mp4|mov|m4v|webm)(\?|$)/i.test(u);
}

export async function PATCH(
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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  try {
    const existing = await getJob(id);
    if (!existing) {
      return Response.json({ error: `job ${id} 不存在` }, { status: 404 });
    }

    const update: {
      caption?: string;
      media_urls?: string[];
      qr_code_url?: string | null;
      media_url?: string | null;
    } = {};

    // ── 文字 ──
    if (typeof body.caption === 'string') {
      const limit = PLATFORM_TEXT_LIMIT[existing.platform] ?? 2200;

      // ⚠️ 冪等 marker 是內部標記，不是貼文內容。
      //    queue.updateDraft() 會自己處理 marker 的保留／補回，
      //    這裡只需要用「乾淨文字」算位元組數。
      const clean = stripDraftMarker(body.caption);

      const bytes = Buffer.byteLength(clean, 'utf8');
      if (bytes > limit) {
        return Response.json(
          {
            error: `文字超過 ${existing.platform} 上限（${bytes} / ${limit} bytes）`,
            bytes,
            limit,
          },
          { status: 409 }
        );
      }

      update.caption = clean;
    }

    // ── 配圖 ──
    // media_urls 是「最終輪播順序」的單一事實來源（含 QR Code 在最後），
    // 這與 createDraft 的 buildMediaUrls() 規則一致。
    const hasMediaUrls = Array.isArray(body.media_urls);
    const hasQr =
      typeof body.qr_code_url === 'string' || body.qr_code_url === null;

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
        // 🔴 影片不能當配圖（Isaac：如果是影片就不要用）
        if (isVideoUrl(u)) {
          return Response.json(
            { error: `配圖不能是影片（Threads 輪播只吃圖片）：${u}` },
            { status: 400 }
          );
        }
      }

      const qr =
        hasQr && typeof body.qr_code_url === 'string'
          ? body.qr_code_url
          : existing.qr_code_url;

      update.media_urls = buildMediaUrls(urls, qr);

      // 同步單圖欄位（相容舊邏輯 / 單圖貼文）
      update.media_url = update.media_urls[0] ?? null;
    }

    if (hasQr) {
      const qr = body.qr_code_url as string | null;
      if (qr) {
        if (!isPublicHttpsUrl(qr)) {
          return Response.json(
            { error: `QR Code 網址必須是公開 https URL：${qr}` },
            { status: 400 }
          );
        }
      }
      update.qr_code_url = qr;
    }

    if (typeof body.media_url === 'string') {
      if (body.media_url && !isPublicHttpsUrl(body.media_url)) {
        return Response.json(
          { error: `配圖網址必須是公開 https URL：${body.media_url}` },
          { status: 400 }
        );
      }
      // 🔴 影片不能當配圖（Isaac：如果是影片就不要用）
      if (body.media_url && isVideoUrl(body.media_url)) {
        return Response.json(
          { error: `配圖不能是影片（Threads 輪播只吃圖片）：${body.media_url}` },
          { status: 400 }
        );
      }
      update.media_url = body.media_url || null;
    }

    if (Object.keys(update).length === 0) {
      return Response.json({ error: '沒有要更新的欄位' }, { status: 400 });
    }

    const updated = await updateDraft(id, update);

    return Response.json({
      ok: true,
      job: updated,
      caption_bytes: Buffer.byteLength(stripDraftMarker(updated.caption ?? ''), 'utf8'),
    });
  } catch (e) {
    console.error(`[social/publish] PATCH ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
