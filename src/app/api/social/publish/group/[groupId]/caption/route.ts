/**
 * 內容群組貼文文字編輯 API — 三平台文案一次改
 *
 * 路由：PATCH /api/social/publish/group/<groupId>/caption
 *
 * ⭐ 2026-12-29 Isaac：「web 的文字內容不能修改」
 *
 * 為什麼需要
 * ----------
 * 審核台有兩種卡片：
 *   1. 單篇卡片（沒有 content_group_id）→ 有 textarea 可編輯文字
 *      → 走 PATCH /api/social/publish/<id>
 *   2. 群組卡片（三平台勾選那張）→ **原本完全沒有文字編輯 UI**
 *      → 只有唯讀的 <p>{displayCaption(j.caption)}</p>
 *
 * 實測：162 筆草稿裡有 117 筆帶 content_group_id（72%）
 * → 這 72% 的文案在 web 上都改不了 → 這就是 Isaac 回報的根因。
 *
 * body：
 *   {
 *     caption?: string,                    // 統一文案（一次套用到所有平台）
 *     captions?: { [platform]: string }    // 分平台文案（各平台各自不同的字）
 *   }
 *
 * ⚠️ 兩種模式的差別：
 *   - 群組內三平台文案**本來就相同**（同一則內容建三筆 job，常見情況）
 *     → 前端送 { caption } → 一次套用到所有平台的 draft
 *   - 群組內三平台文案**本來就不同**（Threads 精簡版 / FB・IG 完整版）
 *     → 前端送 { captions } → 每個平台拿到自己的字
 *
 * ⚠️ 安全閘門（與 updateGroupMedia / 單篇 PATCH 一致）：
 *   - 只改 status 為 draft / rejected 的主貼
 *     （已 approved 的跳過 → 否則「實際發出去的」會與「核准時看到的」不一致）
 *   - 回覆鏈（reply_to_job_id 不為 null）不參與（自回覆一律純文字）
 *   - 文字上限用「群組內各平台上限的最小值」（最大公因數）
 *   - 這裡**不會**發布任何東西 → 改完還是要另外 approve
 */

import { NextRequest } from 'next/server';
import { listGroupJobs, stripDraftMarker, updateGroupCaption } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { THREADS_TEXT_LIMIT } from '@/lib/social/publish-threads';
// ⭐ 2026-12-26：文字長度計算（實測證實是 code points，不是 bytes）
import { charLength } from '@/lib/social/text-length';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 各平台的文字上限（字元 / code points）。
 *
 * ⚠️ 與 `src/app/api/social/publish/[id]/route.ts` 的 PLATFORM_TEXT_LIMIT 保持一致。
 *    Threads 的 500 是**實測值**（中文 500 字 ✅、501 ❌）→ 見 text-length.ts 的註解。
 */
const PLATFORM_TEXT_LIMIT: Record<string, number> = {
  threads: THREADS_TEXT_LIMIT, // 500 字元（實測值）
  instagram: 2200,
  facebook: 63206,
};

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

  const hasCaption = typeof body.caption === 'string';
  const captionsRaw = body.captions;
  const hasCaptions =
    !!captionsRaw &&
    typeof captionsRaw === 'object' &&
    !Array.isArray(captionsRaw);

  if (!hasCaption && !hasCaptions) {
    return Response.json({ error: '沒有要更新的欄位' }, { status: 400 });
  }

  try {
    // ── 讀群組 → 算「群組內各平台上限的最小值」 ──
    const jobs = await listGroupJobs(groupId);
    const mainJobs = jobs.filter((j) => !j.reply_to_job_id);
    if (mainJobs.length === 0) {
      return Response.json(
        { error: `找不到群組 ${groupId} 的主貼（可能群組 id 不存在，或只有回覆鏈）` },
        { status: 404 }
      );
    }

    const groupLimit = Math.min(
      ...mainJobs.map((j) => PLATFORM_TEXT_LIMIT[j.platform] ?? 2200)
    );

    // ── 組出「每個平台要寫入的文字」 ──
    const captionByPlatform: Record<string, string> = {};
    if (hasCaption) {
      const unified = body.caption as string;
      for (const j of mainJobs) captionByPlatform[j.platform] = unified;
    }
    if (hasCaptions) {
      const map = captionsRaw as Record<string, unknown>;
      for (const j of mainJobs) {
        const v = map[j.platform];
        if (typeof v === 'string') captionByPlatform[j.platform] = v;
      }
    }

    if (Object.keys(captionByPlatform).length === 0) {
      return Response.json(
        { error: '沒有對應到任何平台的文案' },
        { status: 400 }
      );
    }

    // ── 字元上限檢查（用群組的最小上限 = 最大公因數） ──
    for (const [platform, text] of Object.entries(captionByPlatform)) {
      // ⚠️ 冪等 marker 是內部標記，不是貼文內容 → 用「乾淨文字」算字元數
      const clean = stripDraftMarker(text);
      const chars = charLength(clean);
      if (chars > groupLimit) {
        return Response.json(
          {
            error:
              `文字超過群組共同上限（${chars} / ${groupLimit} 字元）` +
              `—— 群組內 ${mainJobs.map((j) => j.platform).join(' / ')} 取最嚴的上限`,
            chars,
            limit: groupLimit,
            platform,
          },
          { status: 409 }
        );
      }
    }

    // ── 寫入（只改草稿，不發布） ──
    const result = await updateGroupCaption(groupId, captionByPlatform);

    const failed = result.results.filter((r) => !r.ok);
    return Response.json({
      ok: failed.length === 0,
      updated: result.updated,
      skipped: result.skipped,
      results: result.results,
      limit: groupLimit,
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
      `[social/publish] group caption ${groupId} 失敗: ${String(e)}`
    );
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
