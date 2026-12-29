/**
 * 編輯社群發布草稿 ＋ 軟關閉（可個別刪除未核准的貼文）
 *
 * 路由：
 *   PATCH  /api/social/publish/<id>  → 改草稿內容
 *   DELETE /api/social/publish/<id>  → 軟關閉（只 UPDATE，永不 DELETE 資料）
 *
 * PATCH body:{ caption?, media_urls?, qr_code_url?, media_url? }
 *   - **只有出現在 body 的欄位才會被更新**（未出現 = 不改）
 *
 * ⚠️ 這裡**不會**發布任何東西，只改草稿內容。
 *    改完還是要另外呼叫 approve 才會進入發布佇列。
 *
 * 安全語質（與 approve 一致）：
 *   - 只有 draft / rejected 可以改（updateDraft 內部擋）
 *   - 已 approved 的不能改 → 否則「實際發出去的」會與「核准時看到的」不一致
 *   - 文字超過平台上限時擋下（Threads 500 字元），
 *     但**不靜默截斷** —— 截掉半句話的貼文比發不出去更糟。
 *
 * ── DELETE（軟關閉）─────────────────────────────
 * ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
 *
 * 原本審核台只有「退回」→ 退回後狀態變 rejected，
 *   而 drafts API 只回 draft + approved → **被退回的貼文從畫面消失，
 *   Isaac 再也找不到了**（想改內容重排都不行）。
 *
 * ⚠️ 甘田紅線：**一律 UPDATE + soft-close，禁止 DELETE 資料**
 *    → status → 'deleted'，資料本體（caption / media / 簽章）完整保留。
 *    → 用 HTTP DELETE 動詞只是表達「從佇列拿掉」。
 *
 * ⚠️ 哪些可以刪：
 *    - draft / rejected / needs_review → 可刪（還沒真的送出去）
 *    - approved → 可刪（= 取消排程 + 軟關閉；行事曆上顯示的就是這些）
 *    - publishing / published → 不可刪（正在送／已經發出去的歷史）
 */

import { NextRequest } from 'next/server';
import {
  buildMediaUrls,
  getJob,
  isVideoUrl,
  softDeleteJob,
  updateDraft,
} from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { THREADS_TEXT_LIMIT } from '@/lib/social/publish-threads';
// ⭐ 2026-12-29：貼文文字的共用處理（剝 marker + 算字元數）—— 單一事實來源
import {
  countCaptionChars,
  stripMarkerForDisplay,
} from '@/lib/social/caption';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 各平台的文字上限（字元，code points）。 */
const PLATFORM_TEXT_LIMIT: Record<string, number> = {
  threads: THREADS_TEXT_LIMIT, // 500 字元（code points）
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
      remove_media_url?: boolean;
    } = {};

    // ── 文字 ──
    if (typeof body.caption === 'string') {
      const limit = PLATFORM_TEXT_LIMIT[existing.platform] ?? 2200;

      // ⚠️ 冪等 marker 是內部標記，不是貼文內容。
      //    queue.updateDraft() 會自己處理 marker 的保留／補回，
      //    這裡只需要用「乾淨文字」算字元數。
      const clean = stripMarkerForDisplay(body.caption);

      // ⭐ 2026-12-26：算「字元數」（code points），不是 bytes。
      //    實測 Threads 接受中文 500 字（1500 bytes）→ 官方上限是字元不是位元組。
      const chars = countCaptionChars(body.caption);
      if (chars > limit) {
        return Response.json(
          {
            error: `文字超過 ${existing.platform} 上限（${chars} / ${limit} 字元）`,
            chars,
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

      // ⚠️ media_url 的同步已下沉到 queue.updateDraft()
      //    （含「影片草稿要保留 media_url」的特殊處理）。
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
      // ⭐ 2026-12-28：允許傳 null（= 刪除 QR）
      //    舊版 `body.qr_code_url === null` 會被 isPublicHttpsUrl 擋掉 /
      //    queue 那邊也跳過 null → 「刪除 QR」按鈕永遠沒作用。
      update.qr_code_url = qr;
    }

    // ── 媒體本體（media_url）──
    //
    // ⭐ 2026-12-26：影片**可以**放在 media_url（那就是影片本身），
    //    但影片**不能**進 media_urls（配圖 / 輪播）。
    //    Isaac：「影片都沒有替換和刪除功能，要加」→ 需要能換影片、刪影片。
    if (typeof body.media_url === 'string') {
      if (body.media_url && !isPublicHttpsUrl(body.media_url)) {
        return Response.json(
          { error: `媒體網址必須是公開 https URL：${body.media_url}` },
          { status: 400 }
        );
      }
      update.media_url = body.media_url || null;
    }

    // ── 明確要求刪除影片 ──
    if (body.remove_media_url === true) {
      update.remove_media_url = true;
    }

    if (Object.keys(update).length === 0) {
      return Response.json({ error: '沒有要更新的欄位' }, { status: 400 });
    }

    const updated = await updateDraft(id, update);

    return Response.json({
      ok: true,
      job: updated,
      caption_chars: countCaptionChars(updated.caption ?? ''),
    });
  } catch (e) {
    console.error(`[social/publish] PATCH ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}

/**
 * ⭐ 2026-12-28：軟關閉一則貼文（可個別刪除未核准的貼文）。
 *
 * ⚠️ 只 UPDATE，不 DELETE 資料（甘田紅線）。
 */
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

  let reason = '後台手動刪除';
  try {
    const body = (await request.json()) as { reason?: string };
    if (typeof body.reason === 'string' && body.reason.trim()) {
      reason = body.reason.trim();
    }
  } catch {
    // 沒有 body → 用預設原因
  }

  try {
    const result = await softDeleteJob(id, reason);
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 409 });
    }
    return Response.json({ ok: true, id, reason });
  } catch (e) {
    console.error(`[social/publish] 軟關閉 ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
