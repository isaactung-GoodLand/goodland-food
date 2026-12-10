/**
 * 核准並送出社群客服回覆
 *
 * 路由:POST /api/social/inbox/[id]/approve
 *
 * body: { reply?: string }
 *   - 給了 reply → 用人工改過的內容
 *   - 沒給     → 用 draft_reply（自動草稿）
 *
 * ⚠️ 這是「人工核准閘門」的關卡，也是唯一會對客人送出訊息的地方。
 *    Meta 政策第 2 條要求預先填入的內容不得自動送出，
 *    所以送出前一定會先經過這裡。
 *
 * 送出失敗 → 502，且會把錯誤寫進 last_error（status='failed'）。
 */

import { NextRequest } from 'next/server';
import { approveReply, getInbox } from '@/lib/social/inbox';
import { dispatchOne } from '@/lib/social/inbox-dispatch';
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

  let reply: string | undefined;
  try {
    const body = await request.json();
    if (typeof body?.reply === 'string' && body.reply.trim()) {
      reply = body.reply.trim();
    }
  } catch {
    // body 為空是正常的 —— 不給 reply 就用 draft_reply
  }

  try {
    const approved = await approveReply(id, reply);
    const finalReply = approved.draft_reply ?? '';

    // 核准後實際送出
    const result = await dispatchOne(id, finalReply);

    if (!result.ok) {
      const after = await getInbox(id);
      return Response.json(
        { ok: false, error: result.error, message: approved },
        { status: 502 }
      );
    }

    const after = await getInbox(id);
    return Response.json({ ok: true, message: after });
  } catch (e) {
    console.error(`[social/inbox] approve ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
