/**
 * 社群貼文行事曆資料
 *
 * 路由:GET /admin/api/social/calendar
 *
 * ⭐ 2026-12-28 Isaac：「排程中只顯示核準的內容, 未核準的不要顯示」
 *
 * ⚠️ 原本這支回傳**所有狀態**的貼文（註解寫「不管狀態」）
 *    → 行事曆上會出現 37 筆 draft + 19 筆 rejected + 2 筆 needs_review
 *    → Isaac 看到的是「什麼都還沒核准」的假排程 → 誤以為排程滿了
 *
 * → 現在**只回已核准的**（approved / publishing / published）。
 *
 * 「已核准」的定義（對齊 dispatcher 的實際行為）
 * --------------------------------------------------
 *   - `approved`   → 已核准、等待排程時間到 → 會被 dispatcher 送出
 *   - `publishing` → dispatcher 正在送 → 已核准
 *   - `published`  → 已送出去 → 已核准（要看到歷史）
 *   - `needs_review` → ⚠️ **不算**
 *     它是「曾經核准過，但發布失敗需要人處理」→ 沒有送出成功
 *     → 放在行事曆上會讓 Isaac 誤以為「已經排好了」，實際上卡住沒發
 *   - `draft` / `rejected` → 未核准 → **不顯示**
 *
 * ⚠️ 自回覆（reply）的狀態
 *   核准主貼時 `approveWithReplies()` 會把 `draft` 的自回覆一起改成 approved
 *   → 所以自回覆會跟著主貼一起出現（這是對的）。
 *   但若主貼被 reject，自回覆可能還是 draft → 那就不顯示（未核准）。
 *
 * 查詢參數：
 *   from / to  → ISO 日期字串（可選，預設不限）
 *   status     → 篩選狀態（可選，限定在已核准的集合內）
 */

import { NextRequest } from 'next/server';
import { pool } from '@/lib/db';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { stripDraftMarker } from '@/lib/social/queue';
// ⭐ 2026-12-28：媒體型別的單一事實來源（素材網址沒有副檔名 → 要查 DB）
import { resolveMediaKind } from '@/lib/social/media-kind';
// ⭐ 2026-12-28：「已核准」狀態的單一事實來源（server + client 共用）
import { APPROVED_STATUSES } from '@/lib/social/approved-status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ⭐ 2026-12-28：「已核准」的狀態集合（單一事實來源在 approved-status.ts）
 *
 * ⚠️ `needs_review` **不在這裡** —— 那是「核准過但發布失敗」，
 *    沒有真的送出去 → 不該出現在排程表上讓人以為已經排好了。
 */
export { APPROVED_STATUSES } from '@/lib/social/approved-status';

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

  // ⚠️ 2026-12-28：預設只顯示「已核准」的
  //   （原本是「不管狀態」全回 → 行事曆上混著幾十筆未核准的）
  if (status) {
    // 明確指定 status → 仍限制在已核准集合內（不允許繞過）
    if (!APPROVED_STATUSES.includes(status as never)) {
      return Response.json(
        {
          error: `status 只能是 ${APPROVED_STATUSES.join(' / ')}`,
        },
        { status: 400 }
      );
    }
    values.push(status);
    where.push(`status = $${values.length}`);
  } else {
    // ⚠️ Postgres 的佔位符是 $N（不是 MySQL 的 ?）→ 依 values 順序動態編號
    const placeholders = APPROVED_STATUSES.map(
      (_, i) => `$${values.length + 1 + i}`
    );
    values.push(...APPROVED_STATUSES);
    where.push(`status IN (${placeholders.join(', ')})`);
  }

  if (from) {
    values.push(from);
    where.push(`scheduled_for >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    where.push(`scheduled_for <= $${values.length}`);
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

    // ⭐ 2026-12-28：影片判定改用單一事實來源
    //   原本只查副檔名 → 素材網址（/api/social/media/<id>）沒有副檔名
    //   → 影片會被誤判成圖片 → 行事曆上「影片」顯示成「圖片」
    const items: CalendarItem[] = await Promise.all(
      rows.map(async (r) => {
        const mediaUrl = r.media_url ? String(r.media_url) : null;
        const kind = await resolveMediaKind(mediaUrl, async (id) => {
          const { rows: mrows } = await pool.query(
            `SELECT mime_type FROM social_media_assets
              WHERE id = $1 AND disabled_at IS NULL`,
            [id]
          );
          return mrows.length ? mrows[0] : null;
        });

        return {
          id: Number(r.id),
          platform: String(r.platform),
          status: String(r.status),
          content_type: String(r.content_type ?? 'product'),
          caption: stripDraftMarker(r.caption ?? ''),
          scheduled_for: r.scheduled_for
            ? new Date(r.scheduled_for).toISOString()
            : null,
          created_at: new Date(r.created_at).toISOString(),
          approved_at: r.approved_at
            ? new Date(r.approved_at).toISOString()
            : null,
          published_at: r.published_at
            ? new Date(r.published_at).toISOString()
            : null,
          reply_to_job_id: r.reply_to_job_id
            ? Number(r.reply_to_job_id)
            : null,
          reply_after_seconds: r.reply_after_seconds
            ? Number(r.reply_after_seconds)
            : null,
          reply_style: r.reply_style ? String(r.reply_style) : null,
          has_media: !!(mediaUrl || r.media_path),
          media_is_video: kind === 'video',
        };
      })
    );

    return Response.json({ ok: true, items });
  } catch (e) {
    console.error(`[admin/api/social/calendar] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
