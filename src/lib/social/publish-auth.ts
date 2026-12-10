/**
 * 社群發布 API 的管理員驗證。
 *
 * 發布是對外公開的動作,所以這裡採「雙軌」驗證:
 * - 若環境變數 ADMIN_API_KEY 有設定 → 要求 request header 帶 X-Admin-Key
 * - 否則 → 要求帶有效的 admin_session cookie(後台登入 session)
 *
 * 兩者都拿不到 → 401,不放行。
 */

import { getSessionFromCookie } from '@/lib/auth/session';

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export async function isAdminAuthorized(request: Request): Promise<boolean> {
  const key = process.env.ADMIN_API_KEY;
  if (key) {
    if (request.headers.get('x-admin-key') === key) return true;
    // 設定了 API key 時,仍然允許有效的後台 session
  }

  const sessionId = readCookie(request, 'admin_session');
  if (!sessionId) return false;

  const session = await getSessionFromCookie(sessionId);
  return session !== null;
}
