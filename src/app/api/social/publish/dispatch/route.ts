/**
 * 社群發布 dispatcher API
 *
 * 路由:
 *   POST /api/social/publish/dispatch   執行一次發布批次(取 approved 的 job 送出去)
 *   GET  /api/social/publish/dispatch   查看佇列各狀態數量與最近一次發布紀錄
 *
 * ⚠️ 這裡 **不做人工核准**。
 *    核准/退回是 /api/social/publish/[id]/approve|reject 的事。
 *    dispatcher 只負責「把已經核准的內容送出去」。
 *
 * ⚠️ 未經人工核准的內容(draft)不可能被送出 ——
 *    claimDue 只取 approved 的 job,那是整個系統最核心的閘門。
 */

import { NextRequest } from 'next/server';
import { pool } from '@/lib/db';
import { dispatchPublishes } from '@/lib/social/dispatcher';
import { queueSize, type SocialPlatform } from '@/lib/social/queue';
import { SOCIAL_PLATFORMS } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET 要回報的佇列狀態 */
const REPORTED_STATUSES = [
  'draft',
  'approved',
  'publishing',
  'published',
  'needs_review',
] as const;

/** POST 一次最多處理幾筆 */
const MAX_LIMIT = 50;

function isSocialPlatform(v: unknown): v is SocialPlatform {
  return typeof v === 'string' && (SOCIAL_PLATFORMS as readonly string[]).includes(v);
}

/** 取最近一次發布紀錄(沒有就回 null) */
async function lastDispatch() {
  const { rows } = await pool.query(
    `SELECT id, platform, content_id, permalink, published_at, updated_at
       FROM social_publish_jobs
      WHERE status = 'published'
      ORDER BY published_at DESC NULLS LAST, id DESC
      LIMIT 1`
  );
  return rows.length ? rows[0] : null;
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const queue: Record<string, number> = {};
    for (const status of REPORTED_STATUSES) {
      queue[status] = await queueSize(status);
    }
    return Response.json({ ok: true, queue, last_dispatch: await lastDispatch() });
  } catch (e) {
    console.error(`[social/publish/dispatch] GET 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  // body 可有可無 —— 空白 body 就是「照預設跑一輪」
  let body: any = {};
  try {
    const raw = await request.text();
    if (raw && raw.trim() !== '') body = JSON.parse(raw);
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  const { platforms, limit } = body ?? {};

  let platformFilter: SocialPlatform[] | undefined;
  if (platforms !== undefined && platforms !== null) {
    if (!Array.isArray(platforms)) {
      return Response.json({ error: 'platforms must be an array' }, { status: 400 });
    }
    const invalid = platforms.filter((p) => !isSocialPlatform(p));
    if (invalid.length > 0) {
      return Response.json(
        { error: `invalid platform. Must be one of: ${SOCIAL_PLATFORMS.join(', ')}` },
        { status: 400 }
      );
    }
    platformFilter = platforms as SocialPlatform[];
  }

  let cappedLimit: number | undefined;
  if (limit !== undefined && limit !== null) {
    const n = Number(limit);
    if (!Number.isFinite(n) || n < 1) {
      return Response.json({ error: 'invalid limit' }, { status: 400 });
    }
    cappedLimit = Math.min(n, MAX_LIMIT);
  }

  try {
    const summary = await dispatchPublishes({
      platforms: platformFilter,
      limit: cappedLimit,
    });
    return Response.json({ ok: true, summary });
  } catch (e) {
    console.error(`[social/publish/dispatch] POST 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
