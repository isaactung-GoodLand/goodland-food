/**
 * 社群發布佇列 API
 *
 * 路由:
 *   GET  /api/social/publish?status=draft&limit=50   查詢佇列
 *   POST /api/social/publish                         建立草稿(draft)
 *
 * ⚠️ 這裡 **不會** 發布任何東西。
 *    這個 route 只做佇列狀態的建立與查詢,
 *    實際發布由 dispatch(另一支程式)負責,而且只會取 'approved' 的 job。
 */

import { NextRequest } from 'next/server';
import {
  PUBLISH_STATUSES,
  SOCIAL_PLATFORMS,
  createDraft,
  listJobs,
  type PublishStatus,
  type SocialPlatform,
} from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** caption 上限 —— 以最嚴的 Instagram 限字(2200)為準,三平台通用。 */
const MAX_CAPTION = 2200;

function isPublishStatus(v: string | null): v is PublishStatus {
  return !!v && (PUBLISH_STATUSES as readonly string[]).includes(v);
}

function isSocialPlatform(v: unknown): v is SocialPlatform {
  return typeof v === 'string' && (SOCIAL_PLATFORMS as readonly string[]).includes(v);
}

/** media_url 必須是 http(s) 開頭的合法網址。 */
function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const statusParam = url.searchParams.get('status');
  const limitParam = url.searchParams.get('limit');

  if (statusParam !== null && !isPublishStatus(statusParam)) {
    return Response.json(
      { error: `invalid status. Must be one of: ${PUBLISH_STATUSES.join(', ')}` },
      { status: 400 }
    );
  }

  const limit = limitParam === null ? 50 : Number(limitParam);
  if (!Number.isFinite(limit) || limit < 1) {
    return Response.json({ error: 'invalid limit' }, { status: 400 });
  }

  try {
    const jobs = await listJobs(statusParam ?? undefined, Math.min(limit, 200));
    return Response.json({ ok: true, count: jobs.length, jobs });
  } catch (e) {
    console.error(`[social/publish] GET 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  const { platform, target_account_id, media_path, media_url, caption } = body ?? {};

  if (!isSocialPlatform(platform)) {
    return Response.json(
      { error: `invalid platform. Must be one of: ${SOCIAL_PLATFORMS.join(', ')}` },
      { status: 400 }
    );
  }

  if (typeof target_account_id !== 'string' || !target_account_id.trim()) {
    return Response.json({ error: 'target_account_id is required' }, { status: 400 });
  }

  const text = typeof caption === 'string' ? caption : '';
  if (text.length > MAX_CAPTION) {
    return Response.json(
      { error: `caption too long (max ${MAX_CAPTION} chars)` },
      { status: 400 }
    );
  }

  if (media_url !== undefined && media_url !== null && media_url !== '') {
    if (typeof media_url !== 'string' || !isHttpUrl(media_url)) {
      return Response.json(
        { error: 'media_url must be a valid http(s) URL' },
        { status: 400 }
      );
    }
  }

  if (media_path !== undefined && media_path !== null && typeof media_path !== 'string') {
    return Response.json({ error: 'media_path must be a string' }, { status: 400 });
  }

  try {
    const job = await createDraft({
      platform,
      target_account_id: target_account_id.trim(),
      media_path: media_path ?? null,
      media_url: media_url ?? null,
      caption: text,
    });
    return Response.json({ ok: true, job }, { status: 201 });
  } catch (e) {
    console.error(`[social/publish] POST 建立草稿失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
