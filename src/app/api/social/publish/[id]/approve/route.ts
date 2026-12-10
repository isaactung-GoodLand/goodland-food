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
import { approve } from '@/lib/social/queue';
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

  try {
    const job = await approve(id);
    return Response.json({ ok: true, job });
  } catch (e) {
    console.error(`[social/publish] approve ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
