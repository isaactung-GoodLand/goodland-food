/**
 * 改排定時間（不重新核准）
 *
 * 路由:POST /admin/api/social/schedule
 *
 * body:{ id: number, scheduled_for: string | null }
 *
 * ⚠️ 這支只改「什麼時候發」，不改「發什麼」→ 內容不變，無需重新核准。
 *    內容修改走 PATCH /api/social/publish/[id]。
 */

import { NextRequest } from 'next/server';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { reschedule } from '@/lib/social/queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: { id?: unknown; scheduled_for?: unknown };
  try {
    body = (await request.json()) as { id?: unknown; scheduled_for?: unknown };
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  const id = Number.parseInt(String(body.id ?? ''), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return Response.json({ error: 'invalid id' }, { status: 400 });
  }

  let scheduledFor: Date | null = null;
  if (body.scheduled_for !== null && body.scheduled_for !== undefined) {
    const d = new Date(String(body.scheduled_for));
    if (Number.isNaN(d.getTime())) {
      return Response.json({ error: '排定時間格式無效' }, { status: 400 });
    }
    scheduledFor = d;
  }

  try {
    const job = await reschedule(id, scheduledFor);
    return Response.json({ ok: true, job });
  } catch (e) {
    console.error(`[admin/api/social/schedule] 改時間 ${id} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
