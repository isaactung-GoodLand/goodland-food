/**
 * 分類標籤（tag）編輯 API
 *
 * 路由：PATCH /api/social/publish/<id>/tags
 *
 * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
 *   → 待核准的貼文要能加 tag，tag 當作審核台的分類依據。
 *
 * body：
 *   {
 *     tags: string[]        // 分類標籤（空字串會被濾掉、trim、去重，最多 20 個）
 *   }
 *
 * ⚠️ 安全語質（與單篇 caption 編輯一致）：
 *   - 只有 draft / rejected 可以設定（已 approved 的不能改
 *     → 否則「實際發出去的」與「核准時看到的」不一致）
 *   - 回覆鏈（reply_to_job_id 不為 null）不參與（自回覆跟著主貼走）
 *   - 這裡**不會**發布任何東西，只改草稿的分類
 */

import { NextRequest } from 'next/server';
import { getJob, updateJobTags } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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

  if (!Array.isArray(body.tags)) {
    return Response.json({ error: 'tags 必須是陣列' }, { status: 400 });
  }

  const tags = (body.tags as unknown[])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim())
    .filter((t) => t !== '');

  // 每個 tag 長度上限（避免塞超長字串）
  const tooLong = tags.find((t) => t.length > 30);
  if (tooLong) {
    return Response.json(
      { error: `分類標籤最長 30 個字元：「${tooLong}」` },
      { status: 400 }
    );
  }

  try {
    const existing = await getJob(id);
    if (!existing) {
      return Response.json({ error: `job ${id} 不存在` }, { status: 404 });
    }

    const result = await updateJobTags(id, tags);
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 409 });
    }

    return Response.json({ ok: true, id, tags: result.tags });
  } catch (e) {
    console.error(`[social/publish] PATCH tags ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
