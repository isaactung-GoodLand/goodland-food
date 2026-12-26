/**
 * Meta Graph API client — 共用底層
 *
 * 範圍
 * ----
 * Graph API v27.0（2026-11-04 推出，目前最新可用；v28+ 尚未釋出）
 * Threads API v1.0（固定版本，不跟 Graph API 走）
 *
 * 為什麼自寫而不是用 SDK
 * --------------------
 * - Graph API v27 的錯誤碼變更需要精確分類（可重試 vs 永久失敗），
 *   通用 SDK 會把它包成 generic error，丟掉可重試性資訊。
 * - Threads 的 container → publish 流程跟 FB/IG 差異大，
 *   用同一組介面抽象三平台反而更難讀。
 *
 * 安全
 * ----
 * token 一律從參數/env 傳入，不寫進 log、不回傳給 caller。
 * 錯誤訊息會過濾掉 token 字串（Graph API 錯誤偶爾會把 token 帶出來）。
 */

import { createHmac } from 'node:crypto';

export const GRAPH_VERSION = 'v27.0';
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const GRAPH_UPLOAD_BASE = 'https://rupload.facebook.com';
export const THREADS_BASE = 'https://graph.threads.com/v1.0';

// ─────────────────────────────────────────────────────────────
// appsecret_proof
// ─────────────────────────────────────────────────────────────

/**
 * 產生 appsecret_proof。
 *
 * ⚠️ 2026-12-26 實測踩坑：**公式是 HMAC-SHA256(key=app_secret, msg=access_token)**，
 *    不是常見的 `sha256(token + secret)` 也不是 `sha256(secret + token)`。
 *    用錯會得到 `Invalid appsecret_proof provided in the API argument`。
 *
 * 為什麼需要：從伺服器端呼叫 Graph API 時，Meta 要求附上這個簽章。
 * 少了它 → `API calls from the server require an appsecret_proof argument`。
 *
 * 驗證方式（實測）：
 *   hmac(key=secret, msg=token) → ✅ 通過
 *   sha256(token+secret)        → ❌ Invalid appsecret_proof
 *   sha256(secret+token)        → ❌ Invalid appsecret_proof
 *   hmac(key=token, msg=secret) → ❌ Invalid appsecret_proof
 */
export function buildAppSecretProof(token: string, appSecret: string): string {
  return createHmac('sha256', appSecret).update(token).digest('hex');
}

/**
 * 從環境變數取得 app secret。
 *
 * ⚠️ 只在伺服器端使用 —— app secret 是機密，絕不可送到前端。
 *
 * ⚠️ 2026-12-26：環境變數沒有時，改讀 Neon DB 的 `meta_app_credentials`。
 *    原因：Vercel 端沒有 FB_APP_SECRET → 伺服器端呼叫 Graph API 缺 appsecret_proof
 *    → 回 `API calls from the server require an appsecret_proof argument` → 全部失敗。
 *
 *    ⚠️ 這是 async（要查 DB），但 `graphFetch` 是 async → 呼叫端可以 await。
 */
export function appSecretFromEnv(): string | null {
  const v =
    process.env.FB_APP_SECRET ??
    process.env.META_APP_SECRET ??
    process.env.INSTAGRAM_APP_SECRET ??
    process.env.THREADS_APP_SECRET ??
    null;
  return v && v.trim() !== '' ? v.trim() : null;
}

/**
 * ⭐ 取得 app secret：環境變數 → Neon DB。
 *
 * 用法：`await resolveAppSecret()`
 */
export async function resolveAppSecret(): Promise<string | null> {
  const fromEnv = appSecretFromEnv();
  if (fromEnv) return fromEnv;

  // ⚠️ 動態 import → 避免 graph.ts ←→ meta-app-credential-db.ts 的循環相依
  try {
    const { getMetaAppCredential } = await import('./meta-app-credential-db');
    const cred = await getMetaAppCredential('facebook');
    if (cred?.clientSecret) return cred.clientSecret;
  } catch {
    // DB 讀不到 → 回 null
  }

  return null;
}

// ─────────────────────────────────────────────────────────────
// 錯誤分類
// ─────────────────────────────────────────────────────────────

export type FailureKind =
  | 'auth' // token 無效 / 過期 / 被撤銷 → 重試沒用，要人處理
  | 'permission' // 缺 scope → 重試沒用，要人去加權限
  | 'not_found' // 物件不存在（id 錯、已刪除）→ 重試沒用
  | 'rate_limit' // 限流 → 可重試
  | 'transient' // 5xx / 網路 → 可重試
  | 'invalid_request' // 參數錯 → 重試沒用
  | 'media' // 媒體抓不到（URL 非公開等）→ 重試通常沒用
  | 'unknown';

export class GraphError extends Error {
  readonly code: number;
  readonly subcode: number | null;
  readonly kind: FailureKind;
  readonly retryable: boolean;
  readonly fbtrace: string | null;

  constructor(
    message: string,
    code: number,
    subcode: number | null,
    kind: FailureKind,
    retryable: boolean,
    fbtrace: string | null
  ) {
    super(message);
    this.name = 'GraphError';
    this.code = code;
    this.subcode = subcode;
    this.kind = kind;
    this.retryable = retryable;
    this.fbtrace = fbtrace;
  }
}

/**
 * 把 Graph API error code 對應到行為分類。
 *
 * 對應依據：
 * - 190 = invalid/expired token → auth
 * - 102/458/463/467 = session/需要重新授權 → auth
 * - 10 = permission missing → permission
 * - 200 = insufficient permission（回覆留言時的典型碼）→ permission
 * - 4 / 33 / 803 = 物件不存在或無權讀 → not_found
 * - 4 / 17 / 32 / 613 = 呼叫次數或速率限制 → rate_limit
 * - 2 = service temporarily unavailable → transient
 * - 100 = 參數或欄位錯 → invalid_request（但 sub=33 是 not_found）
 */
export function classifyError(code: number, subcode: number | null): FailureKind {
  if (code === 190 || code === 102 || code === 458 || code === 463 || code === 467) {
    return 'auth';
  }
  if (code === 10 || code === 200) return 'permission';
  if (code === 100 && subcode === 33) return 'not_found';
  if (code === 4 || code === 17 || code === 32 || code === 613) return 'rate_limit';
  if (code === 2 || code === 1) return 'transient';
  if (code === 100) return 'invalid_request';
  if (code === 324 || code === 368) return 'media';
  return 'unknown';
}

export function isRetryableKind(kind: FailureKind): boolean {
  return kind === 'rate_limit' || kind === 'transient';
}

/** 把 token 從錯誤訊息裡洗掉，避免寫進 log 或回給 caller。 */
export function scrubToken(text: string, ...tokens: (string | null | undefined)[]): string {
  let out = text;
  for (const t of tokens) {
    if (!t || t.length < 8) continue;
    out = out.split(t).join('[REDACTED]');
  }
  // 順便洗掉任何長度像 token 的字串
  out = out.replace(/EAA[A-Za-z0-9]{20,}/g, '[REDACTED]');
  out = out.replace(/EA[A-Za-z0-9]{50,}/g, '[REDACTED]');
  return out;
}

// ─────────────────────────────────────────────────────────────
// Graph client
// ─────────────────────────────────────────────────────────────

export interface GraphRequestOptions {
  /** POST body（JSON）。給定時用 JSON，否則用 form-urlencoded */
  body?: Record<string, string | number | boolean | undefined | null>;
  /** query string 參數（不含 access_token） */
  params?: Record<string, string | number | boolean | undefined | null>;
  /** 逾時毫秒 */
  timeoutMs?: number;
  /** 重試次數（只對 retryable 錯誤） */
  retries?: number;
  /**
   * HTTP method（預設：有 body → POST，無 body → GET）。
   * DELETE 用於刪除已發布內容（Threads / IG）。
   */
  method?: 'GET' | 'POST' | 'DELETE';
  /**
   * App secret（用來算 appsecret_proof）。
   * 不給 → 從環境變數取（FB_APP_SECRET / META_APP_SECRET / …）。
   */
  appSecret?: string | null;
}

export interface GraphResponse<T = any> {
  data: T;
  /** 原始 body（除錯用） */
  raw: string;
}

function buildQuery(
  params: Record<string, string | number | boolean | undefined | null> | undefined,
  token: string,
  appSecret?: string | null
): string {
  const sp = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      sp.set(k, String(v));
    }
  }
  sp.set('access_token', token);
  // ⚠️ 2026-12-26：伺服器端呼叫 Graph API 必帶 appsecret_proof，
  //    少了會回 `API calls from the server require an appsecret_proof argument`。
  if (appSecret) {
    sp.set('appsecret_proof', buildAppSecretProof(token, appSecret));
  }
  return sp.toString();
}

async function parseError(res: Response, token: string): Promise<GraphError> {
  let raw = '';
  try {
    raw = await res.text();
  } catch {
    raw = '';
  }
  let code = 0;
  let subcode: number | null = null;
  let message = `HTTP ${res.status}`;
  let fbtrace: string | null = null;
  try {
    const j = JSON.parse(raw);
    if (j?.error) {
      code = Number(j.error.code ?? 0);
      subcode = j.error.error_subcode != null ? Number(j.error.error_subcode) : null;
      message = String(j.error.message ?? message);
      fbtrace = j.error.fbtrace_id ?? null;
    }
  } catch {
    /* non-JSON body */
  }
  const kind = classifyError(code, subcode);
  return new GraphError(
    scrubToken(message, token),
    code,
    subcode,
    kind,
    isRetryableKind(kind),
    fbtrace
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 呼叫 Graph API。
 *
 * 只對 retryable 錯誤（限流 / 5xx）自動重試，其餘直接丟 GraphError。
 * 指數退避 + jitter，避免多個 job 同時撞牆。
 */
export async function graphFetch<T = any>(
  path: string,
  token: string,
  opts: GraphRequestOptions = {}
): Promise<GraphResponse<T>> {
  const {
    body,
    params,
    timeoutMs = 30_000,
    retries = 2,
    method,
    appSecret,
  } = opts;

  const secret = appSecret ?? (await resolveAppSecret());

  const url = path.startsWith('http')
    ? (() => {
        // 絕對 URL：把 access_token 加到既有 query
        const u = new URL(path);
        u.searchParams.set('access_token', token);
        if (secret) {
          u.searchParams.set('appsecret_proof', buildAppSecretProof(token, secret));
        }
        return u.toString();
      })()
    : `${GRAPH_BASE}${path.startsWith('/') ? path : `/${path}`}?${buildQuery(params, token, secret)}`;

  let lastErr: GraphError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const httpMethod = method ?? (body ? 'POST' : 'GET');
      const init: RequestInit = { signal: controller.signal, method: httpMethod };
      if (body) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(body);
      }
      const res = await fetch(url, init);
      if (!res.ok) {
        const err = await parseError(res, token);
        if (err.retryable && attempt < retries) {
          lastErr = err;
          const delay = 800 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
          await sleep(delay);
          continue;
        }
        throw err;
      }
      const text = await res.text();
      let data: any;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return { data, raw: text };
    } catch (e) {
      if (e instanceof GraphError) throw e;
      // fetch 層級錯誤（網路/逾時）→ transient，可重試
      const msg = e instanceof Error ? e.message : String(e);
      const err = new GraphError(
        scrubToken(msg, token),
        0,
        null,
        'transient',
        true,
        null
      );
      lastErr = err;
      if (attempt < retries) {
        const delay = 800 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
        await sleep(delay);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr ?? new GraphError('unknown failure', 0, null, 'unknown', false, null);
}

/** 把 GraphError 轉成安全的、可存進 DB 的錯誤字串。 */
export function describeError(e: unknown): string {
  if (e instanceof GraphError) {
    return `[${e.kind}/code=${e.code}${e.subcode ? `/sub=${e.subcode}` : ''}] ${e.message}`.slice(0, 500);
  }
  if (e instanceof Error) return `[error] ${e.message}`.slice(0, 500);
  return '[error] unknown';
}

/** 是否值得自動重試（會把 outbox 退回 queued）。 */
export function isRetryableError(e: unknown): boolean {
  return e instanceof GraphError && e.retryable;
}
