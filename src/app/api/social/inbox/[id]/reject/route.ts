/**
 * 退回社群客服回覆草稿
 *
 * 路由:POST /api/social/inbox/[id]/reject
 *
 * body 可帶 { reason } —— 退回理由會記在 last_error，方便日後重擬。
 *
 * ⚠️ 這裡不會送出任何訊息，只做狀態轉移。
 */

import { NextRequest } from 'next/server';
import { rejectReply } from '@/lib/social/inbox';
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

  let reason: string | undefined;
  try {
    const body = await request.json();
    if (typeof body?.reason === 'string' && body.reason.trim()) {
      reason = body.reason.trim();
    }
  } catch {
    // body 為空是正常的 —— 退回可以沒有理由
  }

  try {
    const message = await rejectReply(id, reason);
    return Response.json({ ok: true, message });
  } catch (e) {
    console.error(`[social/inbox] reject ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
