import { GRAPH_BASE, THREADS_BASE } from './graph';
// ⭐ 2026-12-26：App 憑證（client_id / client_secret / config_id）可從 Neon DB 讀
//    → Vercel 不需要設定 FB_APP_ID / FB_APP_SECRET 環境變數
import {
  resolveFacebookAppCredentials,
  resolveInstagramAppCredentials,
  resolveThreadsAppCredentials,
} from './meta-app-credential-db';

/**
 * 把 Facebook user access token 換成 Threads 的長效 token。
 *
 * 官方（2026-12-25 經 Gemini CLI 交叉查證 developers.facebook.com/docs/threads-api）：
 *   GET https://graph.threads.com/access_token
 *     ?grant_type=th_exchange_token
 *     &access_token=<threads 短效 token>
 *     &client_secret=<threads app secret>
 *
 * ⚠️ Threads use case 的 Settings 頁有**獨立的 Threads App ID / Secret**，
 *    跟 Facebook App ID 不是同一組。程式用環境變數 THREADS_APP_SECRET，
 *    沒設定時退回 FB_APP_SECRET —— 退回是否正確**待確認**。
 *
 * 回傳 null 代表交換失敗 —— 呼叫端不應視為致命錯誤。
 */
export async function exchangeThreadsToken(
  threadsUserToken: string,
  /** ⚠️ 2026-12-26：可由呼叫端傳入（從 DB 讀到的 Threads App secret） */
  appSecretOverride?: string | null
): Promise<string | null> {
  // ⚠️ 官方文件（2025-03-27 版）：th_exchange_token 要用
  //    **Threads app secret**（App Dashboard > App settings > Basic > Threads App secret），
  //    不是 Facebook App Secret。用 FB 的 secret 大機率會失敗。
  //    沒有設定 THREADS_APP_SECRET 時退回 FB_APP_SECRET —— 退回值**可能不對**，
  //    錯誤訊息會表現成 "invalid client secret"。
  const clientSecret =
    appSecretOverride ??
    process.env.THREADS_APP_SECRET ??
    process.env.FB_APP_SECRET;
  if (!clientSecret) return null;

  try {
    const url = new URL(`${THREADS_BASE}/access_token`);
    url.searchParams.set('grant_type', 'th_exchange_token');
    url.searchParams.set('access_token', threadsUserToken);
    url.searchParams.set('client_secret', clientSecret);

    const res = await fetch(url.toString());
    const data = await res.json();
    const token = data?.access_token;
    return typeof token === 'string' && token ? token : null;
  } catch {
    return null;
  }
}

/**
 * 交換 OAuth Code 並取得粉專權限資訊
 */
export async function exchangeOAuthCode(
  code: string,
  /**
   * ⭐ 2026-12-26：用哪個 use case configuration 的 config_id 來換 token。
   *
   * 實測：FB 組態 1829955018303035 → pages_*；IG 組態 1076736232106776 → instagram_*。
   * 帶錯 → Invalid Scopes。
   *
   * 給 null → 兩個 config_id 都試（保持舊流程相容）。
   */
  configPurpose: 'facebook' | 'instagram' | 'threads' | null = null
): Promise<
  | {
      ok: true;
      token: string;
      pageId: string | null;
      pageToken: string | null;
      /** 粉專名稱（顯示用） */
      pageName: string | null;
      /** 可管理的所有粉專 */
      managedPages: Array<{
        id: string;
        name: string | null;
        accessToken: string | null;
        tasks: string[];
      }>;
      /** token 的 scope 清單（稽核用） */
      scopes: string[] | null;
      /** 到期時間（Unix 秒）；null = 永不過期 */
      expiresAt: number | null;
      threadsId: string | null;
      threadsToken: string | null;
      /** Instagram 專業帳號數字 ID */
      igId: string | null;
      /** Instagram username */
      igName: string | null;
    }
  | { ok: false; error: string }
> {
  // ⚠️ 2026-12-25：redirect_uri 可被覆寫（OAUTH_REDIRECT_URI）。
  //    原因：OAuth code 是**綁定**發起授權時那個 redirect_uri 的。
  //    若用 https://localhost/ 授權，交換時就必須用同一個值，
  //    否則 Meta 會拒絕 → 所以兩個值必須能切換。
  const redirectUri =
    process.env.OAUTH_REDIRECT_URI ??
    process.env.FB_REDIRECT_URI ??
    'https://goodland-food.vercel.app/api/social/oauth/callback';

  // ⭐⭐⭐ 2026-12-26：憑證來源改成「環境變數 → Neon DB」。
  //
  // 為什麼：Vercel 端沒有 FB_APP_ID / FB_APP_SECRET → callback 回
  // 「缺少必要的環境變數」→ Isaac 點完授權跳回來只看到錯誤（實測）。
  //
  // → 把 App 憑證存進 DB（meta_app_credentials 表），callback 直接讀。
  //    結果：**Vercel 不需要設定任何 env**，Isaac 也不必進 Vercel 後台貼憑證。
  //
  // ⚠️ 環境變數仍優先（保留既有部署的行為，不破壞相容性）。
  const fbCreds = await resolveFacebookAppCredentials();
  const threadsCreds = await resolveThreadsAppCredentials();

  const fbClientId = fbCreds.clientId;
  const fbClientSecret = fbCreds.clientSecret;
  // ⭐ 2026-12-26：依 configPurpose 選對應的 config_id
  //    （FB 組態 → pages_*；IG 組態 → instagram_*；帶錯就 Invalid Scopes）
  const fbConfigId =
    configPurpose === 'instagram'
      ? (await resolveInstagramAppCredentials()).configId
      : configPurpose === 'facebook'
        ? fbCreds.configId
        : fbCreds.configId;

  // ⚠️ 2026-12-25 修正：原本這裡「FB_APP_ID / FB_APP_SECRET 缺一就直接失敗」。
  //    但 Threads 的授權流程根本不需要 FB 憑證（用 Threads App ID/Secret 就行），
  //    → 只跑 Threads 的 App 會被擋在門外，回「缺少必要的環境變數」。
  //    現在改成：FB 憑證只影響「要不要嘗試 FB 端點」，不是必要條件。
  //    兩個端點都沒有可用憑證時才真的失敗。
  const hasFbCreds = !!(fbClientId && fbClientSecret);
  if (!hasFbCreds && !threadsCreds.clientId) {
    return {
      ok: false,
      error:
        '缺少必要的環境變數（需要 THREADS_APP_ID / THREADS_APP_SECRET，或 FB_APP_ID / FB_APP_SECRET）—— 也沒有 DB 裡的 App 憑證',
    };
  }

  // 1. 換 User Access Token
  //
  // ⚠️ 2026-12-25：官方文件有兩條路徑，兩種 code 都要能換。
  //
  //   (a) Facebook 授權（threads.com/oauth/authorize 也會跳回同一個 callback）
  //       → POST graph.facebook.com/oauth/access_token
  //         參數：client_id / client_secret / redirect_uri / code
  //
  //   (b) Threads 專屬授權（官方文件 2026-08-12 版）
  //       → POST graph.threads.com/oauth/access_token
  //         參數：client_id(=Threads App ID) / client_secret(=Threads App secret)
  //                / redirect_uri / code
  //
  //   策略：先試 Threads 端點（用 Threads 的 client_id/secret），
  //   失敗再退回 Facebook 端點（用 FB 的 client_id/secret）。
  //   → 兩種授權方式產的 code 都能處理，不用管 Isaac 從哪個入口點進來。
  //
  //   ⚠️ 授權回跳的網址末尾可能多一段 "#_"（官方說要 strip it out）。
  //   它在 fragment 不進 query，但保險起見在呼叫端也會剝掉。

  const threadsClientId = threadsCreds.clientId ?? fbClientId;
  const threadsClientSecret = threadsCreds.clientSecret ?? fbClientSecret;

  const attempts: Array<{
    base: string;
    id: string;
    secret: string;
    /** 只有 Facebook Login for Business 的 code 需要帶 config_id */
    configId?: string;
  }> = [];
  if (threadsClientId && threadsClientSecret) {
    attempts.push({
      base: `${THREADS_BASE}/oauth/access_token`,
      id: threadsClientId,
      secret: threadsClientSecret,
    });
  }
  if (fbClientId && fbClientSecret) {
    attempts.push({
      base: `${GRAPH_BASE}/oauth/access_token`,
      id: fbClientId,
      secret: fbClientSecret,
      configId: fbConfigId ?? undefined,
    });
  }

  let userToken: string | undefined;
  let lastError = '無法交換 Access Token';

  // ⚠️ 2026-12-25 修正：redirect_uri 的尾斜線陷阱。
  //
  //    官方文件明確說：
  //    「Make sure this exactly matches one of the base URIs in your list of valid OAuth URIs.
  //     Keep in mind that the App Dashboard might have added a trailing slash to your URIs,
  //     so we recommend that you verify by checking the list.」
  //
  //    → 後台清單裡可能是「有尾斜線」，而我們送出的是「沒尾斜線」→
  //      Meta 會回 redirect_uri 不符 → code 交換失敗。
  //    → 現在自動產生「有 / 沒尾斜線」兩個版本，依序嘗試。
  const redirectVariants = redirectUri.endsWith('/')
    ? [redirectUri, redirectUri.slice(0, -1)]
    : [redirectUri, `${redirectUri}/`];

  for (const attempt of attempts) {
    for (const redirect of redirectVariants) {
      const tokenUrl = new URL(attempt.base);
      tokenUrl.searchParams.set('client_id', attempt.id);
      tokenUrl.searchParams.set('client_secret', attempt.secret);
      tokenUrl.searchParams.set('redirect_uri', redirect);
      tokenUrl.searchParams.set('code', code);
      // ⚠️ 2026-12-26：Facebook Login for Business（use case configuration）
      //    回傳的 code 必須帶 config_id 交換，否則回「Invalid Scopes」。
      //    實測：IG 組態 1076736232106776、FB 組態 1829955018303035 都靠它才通。
      if (attempt.configId) {
        tokenUrl.searchParams.set('config_id', attempt.configId);
      }

      try {
        const res = await fetch(tokenUrl.toString());
        const data = await res.json();
        if (res.ok && data?.access_token) {
          userToken = data.access_token;
          break;
        }
        lastError = data?.error?.message ?? lastError;
        // redirect_uri 明顯不符時，換另一個尾斜線版本再試
        if (/redirect_uri|redirect uri/i.test(String(data?.error?.message ?? ''))) {
          continue;
        }
      } catch {
        // 換下一個端點試
      }
      // 換端點（不是 redirect 版本的問題）→ 跳出內圈
      break;
    }
    if (userToken) break;
  }

  if (!userToken) {
    return { ok: false, error: lastError };
  }

  // 2. 取得粉專清單
  const accountsUrl = new URL(`${GRAPH_BASE}/me/accounts`);
  accountsUrl.searchParams.set('fields', 'id,name,access_token,tasks');
  accountsUrl.searchParams.set('access_token', userToken);

  let pageId: string | null = null;
  let pageToken: string | null = null;
  let pageName: string | null = null;

  /**
   * ⭐ 2026-12-26：把「可管理的所有粉專」都記下來。
   *   只存第一個會讓 Isaac 有多個粉專時存錯 → 發到別的粉專去。
   *   → 現在全部回傳，callback 可以全部寫進 DB。
   */
  const managedPages: Array<{
    id: string;
    name: string | null;
    accessToken: string | null;
    tasks: string[];
  }> = [];

  try {
    const res = await fetch(accountsUrl.toString());
    const data = await res.json();
    if (res.ok && Array.isArray(data.data)) {
      for (const p of data.data) {
        managedPages.push({
          id: String(p.id),
          name: p.name ?? null,
          accessToken: p.access_token ?? null,
          tasks: Array.isArray(p.tasks) ? p.tasks : [],
        });
      }
      // 找第一個包含 CREATE_CONTENT 權限的頁面
      const page = data.data.find((p: any) => Array.isArray(p.tasks) && p.tasks.includes('CREATE_CONTENT'));
      if (page) {
        pageId = String(page.id);
        pageToken = page.access_token ?? null;
        pageName = page.name ?? null;
      }
    }
  } catch {
    // 忽略錯誤，視為沒有可用粉專
  }

  /**
   * 2.5 取 token 的 scope 清單（稽核用）
   *
   * ⚠️ debug_token 需要 App token（app_id|app_secret）當 access_token。
   *    拿不到不影響後續流程 → scopes 留 null。
   */
  let scopes: string[] | null = null;
  let expiresAt: number | null = null;

  try {
    const dbgUrl = new URL(`${GRAPH_BASE}/debug_token`);
    dbgUrl.searchParams.set('input_token', userToken);
    dbgUrl.searchParams.set('access_token', `${fbClientId}|${fbClientSecret}`);

    const res = await fetch(dbgUrl.toString());
    const data = await res.json();
    if (res.ok && data?.data) {
      scopes = Array.isArray(data.data.scopes) ? data.data.scopes : null;
      const exp = Number(data.data.expires_at ?? 0);
      // ⚠️ Meta 的 long-lived token 回 expires_at = 0 → 代表永不過期
      expiresAt = exp > 0 ? exp : null;
    }
  } catch {
    // 忽略
  }

  // 3. 取 Threads 帳號 id
  //
  // ⚠️ 2026-12-25 新增：Threads 的 publishing target id 不是 Page id，
  //    是另一個數字（Threads 專屬 user id）。沒有它 publish-threads.ts 無法發文。
  //
  //    抓法：同一支 user token 打 graph.threads.com/v1.0/me
  //    —— 需要 threads_basic scope。若沒授權，會回 code 190 / 403，
  //    這裡不視為致命錯誤（threadsId = null），因為可能本來就只想用 IG。
  let threadsId: string | null = null;

  try {
    const threadsUrl = new URL(`${THREADS_BASE}/me`);
    threadsUrl.searchParams.set('fields', 'id,username');
    threadsUrl.searchParams.set('access_token', userToken);

    const res = await fetch(threadsUrl.toString());
    const data = await res.json();
    if (res.ok && data?.id) {
      threadsId = String(data.id);
    }
  } catch {
    // Threads 未授權 → 不影響 Page/IG 流程
  }

  // ── 4. 換 Threads 長效 token ──
  //
  // ⚠️ 2026-12-25：這一步是後來才補上的。
  //    原始流程拿到 Threads 帳號 id 就結束，token 沒有被持久化，
  //    dispatcher 只能用環境變數裡的舊 token（scope 不足）→ 發不出去。
  //
  //    只有在真的拿到 threadsId 時才嘗試交換；失敗不視為致命。
  let threadsToken: string | null = null;
  if (threadsId) {
    threadsToken = await exchangeThreadsToken(userToken, threadsCreds.clientSecret);
  }

  // ── 5. 取 Instagram 專業帳號 ──
  //
  // ⭐ 2026-12-26 新增。
  // IG 發布需要「IG Professional Account 的數字 ID」（17-18 位），
  // 不是 username（goodland.food），也不是 ig_id（短 id）。
  //
  // 抓法：同一支 user token 打 graph.facebook.com/v27.0/me/accounts
  //   → 每個 Page 的 instagram_business_account 欄位
  //   （但那個欄位在 IG-only 授權時不會出現）。
  //
  // → 所以改用「用 user token 打 /me?fields=instagram_business_account」，
  //    這在「Facebook Login for Business + IG」的授權下會回。
  let igId: string | null = null;
  let igName: string | null = null;

  try {
    const meUrl = new URL(`${GRAPH_BASE}/me`);
    meUrl.searchParams.set(
      'fields',
      'id,name,instagram_business_account'
    );
    meUrl.searchParams.set('access_token', userToken);

    const res = await fetch(meUrl.toString());
    const data = await res.json();
    const iba = data?.instagram_business_account;
    if (res.ok && iba?.id) {
      igId = String(iba.id);
      igName = iba.username ?? null;
    }
  } catch {
    // IG 未授權 → 不影響 Page/Threads 流程
  }

  return {
    ok: true,
    token: userToken,
    pageId,
    pageToken,
    pageName,
    managedPages,
    scopes,
    expiresAt,
    threadsId,
    threadsToken,
    igId,
    igName,
  };
}
