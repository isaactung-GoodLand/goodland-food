/**
 * 社群客服收件箱 API
 *
 * 路由:
 *   GET  /api/social/inbox?status=drafted&limit=50   查詢收件箱
 *   POST /api/social/inbox                            從 FB 同步留言 + 私訊
 *
 * ⚠️ POST 只會「讀取並建立草稿」，不會送出任何回覆。
 *    真正送出必須呼叫 POST /api/social/inbox/[id]/approve（人工核准）。
 */

import { NextRequest } from 'next/server';
import {
  INBOX_STATUSES,
  listInbox,
  syncInbox,
  type InboxStatus,
} from '@/lib/social/inbox';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isInboxStatus(v: string | null): v is InboxStatus {
  return !!v && (INBOX_STATUSES as readonly string[]).includes(v);
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const statusParam = url.searchParams.get('status');
  const limitParam = url.searchParams.get('limit');

  if (statusParam !== null && !isInboxStatus(statusParam)) {
    return Response.json(
      { error: `invalid status. Must be one of: ${INBOX_STATUSES.join(', ')}` },
      { status: 400 }
    );
  }

  const limit = limitParam === null ? 50 : Number(limitParam);
  if (!Number.isFinite(limit) || limit < 1) {
    return Response.json({ error: 'invalid limit' }, { status: 400 });
  }

  try {
    const messages = await listInbox(statusParam ?? undefined, Math.min(limit, 200));
    return Response.json({ ok: true, count: messages.length, messages });
  } catch (e) {
    console.error(`[social/inbox] GET 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

/**
 * 觸發同步。
 *
 * body 可選帶 { pageId, token, lookbackDays }（token 通常讓它從 env 讀）。
 */
export async function POST(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: any = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  try {
    const synced = await syncInbox({
      pageId: typeof body?.pageId === 'string' ? body.pageId : undefined,
      token: typeof body?.token === 'string' ? body.token : undefined,
      lookbackDays:
        typeof body?.lookbackDays === 'number' ? body.lookbackDays : undefined,
    });
    return Response.json({ ok: true, synced });
  } catch (e) {
    console.error(`[social/inbox] POST 同步失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
