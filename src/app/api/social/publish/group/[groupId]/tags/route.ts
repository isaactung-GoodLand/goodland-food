/**
 * 內容群組分類標籤（tag）編輯 API — 三平台一次套用
 *
 * 路由：PATCH /api/social/publish/group/<groupId>/tags
 *
 * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
 *
 * 為什麼需要
 * ----------
 * 後端原本只有**單篇**的 tag API（`PATCH /api/social/publish/<id>/tags`）
 * → 但審核台有兩種卡片，實測 162 筆草稿裡 117 筆（72%）是**群組卡片**
 *   （三平台勾選那張）
 * → 在群組卡片上無法「一次套用到三個平台」→ 只能一則一則點 → 太慢、也容易漏。
 *
 * → 所以補一支群組層級的 tag API（結構比照 group/[groupId]/media、group/[groupId]/caption）。
 *
 * body：
 *   {
 *     tags: string[]     // 分類標籤（空字串會被濾掉、trim、去重，最多 20 個、每個 30 字元內）
 *   }
 *
 * ⚠️ 安全閘門（與群組文字／媒體編輯一致）：
 *   - 回覆鏈（reply_to_job_id 不為 null）**不參與**
 *     （自回覆一律純文字、跟著主貼走，不需要自己的分類）
 *   - 只改 status='draft' / 'rejected' 的主貼
 *     （已 approved 的唯讀 → 否則「實際發出去的」與「核准時看到的」不一致）
 *   - 這裡**不會**發布任何東西 → 改完還是要另外 approve
 */

import { NextRequest } from 'next/server';
import { listGroupJobs, updateJobTags } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 每個 tag 的長度上限（與單篇 tags API 一致）。 */
const TAG_MAX_LENGTH = 30;
/** 每則貼文的 tag 數量上限（與單篇 tags API 一致）。 */
const TAG_MAX_COUNT = 20;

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

  if (!Array.isArray(body.tags)) {
    return Response.json({ error: 'tags 必須是陣列' }, { status: 400 });
  }

  // ── 整理 tag（trim → 去空白 → 去重） ──
  const tags = Array.from(
    new Set(
      (body.tags as unknown[])
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim())
        .filter((t) => t !== '')
    )
  );

  // ⚠️ 長度上限要在送出前擋（超過就整批退回，不要寫一半）
  const tooLong = tags.find((t) => t.length > TAG_MAX_LENGTH);
  if (tooLong) {
    return Response.json(
      { error: `分類標籤最長 ${TAG_MAX_LENGTH} 個字元：「${tooLong}」` },
      { status: 400 }
    );
  }
  if (tags.length > TAG_MAX_COUNT) {
    return Response.json(
      { error: `分類標籤最多 ${TAG_MAX_COUNT} 個` },
      { status: 400 }
    );
  }

  try {
    const jobs = await listGroupJobs(groupId);
    const mainJobs = jobs.filter((j) => !j.reply_to_job_id);
    if (mainJobs.length === 0) {
      return Response.json(
        {
          error: `找不到群組 ${groupId} 的主貼（可能群組 id 不存在，或只有回覆鏈）`,
        },
        { status: 404 }
      );
    }

    const results: Array<{
      id: number;
      platform: string;
      ok: boolean;
      reason?: string;
    }> = [];
    let updated = 0;
    let skipped = 0;

    for (const job of mainJobs) {
      // 已核准的不改（可能已被 dispatcher 取走）→ 跟群組文字／媒體編輯同一套規則
      if (job.status !== 'draft' && job.status !== 'rejected') {
        skipped += 1;
        results.push({
          id: job.id,
          platform: job.platform,
          ok: false,
          reason: `狀態為 ${job.status}，不可設定分類`,
        });
        continue;
      }

      const r = await updateJobTags(job.id, tags);
      if (r.ok) {
        updated += 1;
        results.push({ id: job.id, platform: job.platform, ok: true });
      } else {
        skipped += 1;
        results.push({
          id: job.id,
          platform: job.platform,
          ok: false,
          reason: r.reason ?? '失敗',
        });
      }
    }

    const failed = results.filter((r) => !r.ok);
    return Response.json({
      ok: failed.length === 0,
      updated,
      skipped,
      results,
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
      `[social/publish] group tags ${groupId} 失敗: ${String(e)}`
    );
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
