/**
 * 社群發布草稿清單 API（後台用）
 *
 * 路由：GET /admin/api/social/drafts
 *
 * ⭐ 2026-12-26：只回傳 **draft**。
 *
 * 為什麼不顯示 rejected：
 *   rejected 這個狀態同時代表兩種完全不同的東西：
 *   1. **人工退回**（Isaac 在審核台按「退回」）→ 值得看，要重擬
 *   2. **系統清退**（測試殘留、重複草稿、被新內容池取代）→ 純垃圾
 *
 *   實測：43 筆 rejected 全部是第 2 種（測試殘留 / duplicate /
 *   superseded_by_content_pool_v5…）。全部混在畫面上，
 *   會讓 Isaac 誤以為網頁壞掉（畫面出現「測試佔位 target」這種內容）。
 *
 *   → 只顯示 draft（人工退回的可從「退回原因」辨識，之後需要再開放）。
 *
 * 已 rejected/published 的不在這裡（那是排程在處理的）。
 *
 * ⭐ 2026-12-26：加入 media_urls（多圖輪播）、qr_code_url、content_type。
 * ⭐ 2026-12-26：加入 caption_bytes（實際會發出去的位元組數）。
 */

import { NextRequest } from 'next/server';
import { listJobs } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { THREADS_TEXT_LIMIT } from '@/lib/social/publish-threads';
// ⭐ 2026-12-26：文字長度計算（實測證實是 code points，不是 bytes）
import { charLength } from '@/lib/social/text-length';
// ⭐ 2026-12-28：草稿媒體的單一事實來源（含 QR 附加 + 影片判定）
import { resolveJobMedia } from '@/lib/social/job-media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 排程冪等 marker（內部標記，顯示時要剝掉）。 */
const DRAFT_MARKER = '[TH]';

/**
 * 剝掉 marker 後的字元數（= 實際會發出去的量）。
 *
 * ⭐ 2026-12-26：原本用 Buffer.byteLength() → 中文 500 字會算成 1500，
 *    遠超 500 上限 → 所有草稿都被標成「超標」。
 *    實測（scripts/probe-threads-text-limit.ts）Threads 接受中文 500 字
 *    → 規則是 code points，不是 bytes。
 */
function captionChars(caption: string): number {
  const stripped = caption.startsWith(DRAFT_MARKER)
    ? caption.slice(DRAFT_MARKER.length).replace(/^\s+/, '')
    : caption;
  return charLength(stripped);
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    // ⚠️ 2026-12-26：取 draft + approved
    //
    //   只取 draft 的後果：Isaac 看到「現有的貼文都是 FB 的」，
    //   因為 Threads 的貼文多已核准（approved）→ 不在審核台裡。
    //
    //   approved 也要顯示的理由：
    //   - 讓 Isaac 看得到「已排定、等著發」的貼文
    //   - 行事曆上排定的就是這些
    //
    //   ⚠️ approved 的貼文**不能編輯**（queue.updateDraft 會擋），
    //      但可以「改時間」（reschedule 允許 approved）。
    const draft = [
      ...(await listJobs('draft', 100)),
      ...(await listJobs('approved', 100)),
    ];

    // 顯示用的精簡欄位（不帶 token 之類的敏感資料 —— job 表本來就沒有）
    const jobs = await Promise.all(
      draft.map(async (j) => {
        // ⭐ 2026-12-28：解析「實際會發出去的媒體」
        //   （media_urls + qr_code_url，影片另外判定）
        const media = await resolveJobMedia(j);

        return {
          id: j.id,
          platform: j.platform,
          target_account_id: j.target_account_id,
          caption: j.caption ?? '',
          /** 實際會發出去的字元數（已剝掉排程 marker） */
          caption_chars: captionChars(j.caption ?? ''),
          /** 該平台的文字上限（字元），0 = 不限 */
          text_limit:
            j.platform === 'threads' ? THREADS_TEXT_LIMIT : 2200,
          /** ⭐ 2026-12-26：回覆鏈資訊（reply = 自回串） */
          reply_to_job_id: j.reply_to_job_id ?? null,
          reply_after_seconds: j.reply_after_seconds ?? null,
          reply_style: j.reply_style ?? null,
          media_url: j.media_url ?? null,
          media_path: j.media_path ?? null,
          /** ⭐ 多圖輪播（順序 = 輪播順序） */
          media_urls: Array.isArray(j.media_urls) ? j.media_urls : [],
          /** ⭐ 賣場 QR Code（產品篇最後一張） */
          qr_code_url: j.qr_code_url ?? null,
          /**
           * ⭐ 2026-12-28：實際會發出去的**圖片**清單（含 QR，最後一張）。
           *   前端直接用這個顯示 → 不用自己重算 → 不會跟 dispatcher 漂移。
           */
          effective_images: media.images,
          /** ⭐ 2026-12-28：影片（不是圖片） */
          effective_video: media.video,
          /** ⭐ 'culture' | 'product' */
          content_type: j.content_type ?? 'product',
          /** ⭐ 2026-12-27：內容群組 id（同一則內容的三平台共用 → 審核台合成一張卡片） */
          content_group_id: j.content_group_id ?? null,
          status: j.status,
          scheduled_for: j.scheduled_for,
          created_at: j.created_at,
          last_error: j.last_error ?? null,
        };
      })
    );

    return Response.json({
      ok: true,
      jobs,
      counts: {
        draft: draft.length,
        culture: jobs.filter((j) => j.content_type === 'culture').length,
        product: jobs.filter((j) => j.content_type === 'product').length,
        over_limit: jobs.filter(
          (j) => j.text_limit > 0 && j.caption_chars > j.text_limit
        ).length,
      },
    });
  } catch (e) {
    console.error(`[admin/api/social/drafts] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
