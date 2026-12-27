/**
 * 核准社群發布草稿
 *
 * 路由:POST /api/social/publish/[id]/approve
 *
 * 這是「人工核准閘門」的關卡 —— 只有經過這裡,
 * 內容才會變成 'approved',進而可能被 dispatch 送出去。
 *
 * ⚠️ 這裡不會實際發布,只做狀態轉移。
 */

import { NextRequest } from 'next/server';
import { approveWithReplies, getJob, validateForApproval } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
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

  // 解析排定時間(可選)。body 可能是空 —— 沒有 body 時不排定。
  let scheduledFor: Date | undefined;
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as { scheduled_for?: string | null };
      if (parsed.scheduled_for) {
        const d = new Date(parsed.scheduled_for);
        if (Number.isNaN(d.getTime())) {
          return Response.json(
            { error: '排定時間格式無效' },
            { status: 400 }
          );
        }
        scheduledFor = d;
      }
    }
  } catch {
    return Response.json({ error: '請求內容格式無效' }, { status: 400 });
  }

  try {
    // 核准前檢查:內容空的、或排定時間在過去的,都不該被核准
    const job = await getJob(id);
    if (!job) {
      return Response.json({ error: `job ${id} 不存在` }, { status: 404 });
    }
    const check = validateForApproval(job, scheduledFor);
    if (!check.ok) {
      return Response.json({ error: check.reason }, { status: 409 });
    }

    const updated = await approveWithReplies(id, scheduledFor);
    return Response.json({
      ok: true,
      job: updated.job,
      // ⭐ 2026-12-27：連帶核准的自回覆數量（前端要顯示給 Isaac 看）
      approvedReplies: updated.replyIds.length,
      approvedReplyIds: updated.replyIds,
    });
  } catch (e) {
    console.error(`[social/publish] approve ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
