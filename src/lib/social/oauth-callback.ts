import { GRAPH_BASE } from './graph';

/**
 * 交換 OAuth Code 並取得粉專權限資訊
 */
export async function exchangeOAuthCode(code: string): Promise<
  | { ok: true; token: string; pageToken: string | null; pageId: string | null }
  | { ok: false; error: string }
> {
  const clientId = process.env.FB_APP_ID;
  const clientSecret = process.env.FB_APP_SECRET;
  const redirectUri = process.env.FB_REDIRECT_URI ?? 'https://goodland-food.vercel.app/api/social/oauth/callback';

  if (!clientId || !clientSecret) {
    return { ok: false, error: '缺少必要的環境變數 (FB_APP_ID/FB_APP_SECRET)' };
  }

  // 1. 換 User Access Token
  const tokenUrl = new URL(`${GRAPH_BASE}/oauth/access_token`);
  tokenUrl.searchParams.set('client_id', clientId);
  tokenUrl.searchParams.set('client_secret', clientSecret);
  tokenUrl.searchParams.set('redirect_uri', redirectUri);
  tokenUrl.searchParams.set('code', code);

  let userToken: string;
  try {
    const res = await fetch(tokenUrl.toString());
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, error: data.error?.message ?? '無法交換 Access Token' };
    }
    userToken = data.access_token;
  } catch (e) {
    return { ok: false, error: '無法連接 Meta API' };
  }

  // 2. 取得粉專清單
  const accountsUrl = new URL(`${GRAPH_BASE}/me/accounts`);
  accountsUrl.searchParams.set('fields', 'id,name,access_token,tasks');
  accountsUrl.searchParams.set('access_token', userToken);

  let pageId: string | null = null;
  let pageToken: string | null = null;

  try {
    const res = await fetch(accountsUrl.toString());
    const data = await res.json();
    if (res.ok && Array.isArray(data.data)) {
      // 找第一個包含 CREATE_CONTENT 權限的頁面
      const page = data.data.find((p: any) => Array.isArray(p.tasks) && p.tasks.includes('CREATE_CONTENT'));
      if (page) {
        pageId = page.id;
        pageToken = page.access_token;
      }
    }
  } catch {
    // 忽略錯誤，視為沒有可用粉專
  }

  return { ok: true, token: userToken, pageId, pageToken };
}
