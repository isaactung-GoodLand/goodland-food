/**
 * 社群貼文行事曆資料
 *
 * 路由:GET /admin/api/social/calendar
 *
 * 回傳所有「有排定時間」的貼文（不管狀態）→ 行事曆頁用。
 * 查詢參數：
 *   from / to  → ISO 日期字串（可選，預設不限）
 *   status     → 篩選狀態（可選）
 */

import { NextRequest } from 'next/server';
import { pool } from '@/lib/db';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { stripDraftMarker } from '@/lib/social/queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CalendarItem {
  id: number;
  platform: string;
  status: string;
  content_type: string;
  caption: string;
  scheduled_for: string | null;
  created_at: string;
  approved_at: string | null;
  published_at: string | null;
  reply_to_job_id: number | null;
  reply_after_seconds: number | null;
  reply_style: string | null;
  has_media: boolean;
  media_is_video: boolean;
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const from = params.get('from');
  const to = params.get('to');
  const status = params.get('status');

  const where: string[] = [];
  const values: unknown[] = [];

  if (from) {
    values.push(from);
    where.push(`scheduled_for >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    where.push(`scheduled_for <= $${values.length}`);
  }
  if (status) {
    values.push(status);
    where.push(`status = $${values.length}`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  try {
    const { rows } = await pool.query(
      `SELECT id, platform, status, content_type, caption, scheduled_for,
              created_at, approved_at, published_at,
              reply_to_job_id, reply_after_seconds, reply_style,
              media_url, media_path
         FROM social_publish_jobs
         ${whereSql}
         ORDER BY scheduled_for NULLS LAST, id`,
      values
    );

    const items: CalendarItem[] = rows.map((r) => ({
      id: Number(r.id),
      platform: String(r.platform),
      status: String(r.status),
      content_type: String(r.content_type ?? 'product'),
      caption: stripDraftMarker(r.caption ?? ''),
      scheduled_for: r.scheduled_for ? new Date(r.scheduled_for).toISOString() : null,
      created_at: new Date(r.created_at).toISOString(),
      approved_at: r.approved_at ? new Date(r.approved_at).toISOString() : null,
      published_at: r.published_at ? new Date(r.published_at).toISOString() : null,
      reply_to_job_id: r.reply_to_job_id ? Number(r.reply_to_job_id) : null,
      reply_after_seconds: r.reply_after_seconds ? Number(r.reply_after_seconds) : null,
      reply_style: r.reply_style ? String(r.reply_style) : null,
      has_media: !!(r.media_url || r.media_path),
      media_is_video: !!(r.media_url && /\.(mp4|mov|m4v|webm)(\?|$)/i.test(String(r.media_url))),
    }));

    return Response.json({ ok: true, items });
  } catch (e) {
    console.error(`[admin/api/social/calendar] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
