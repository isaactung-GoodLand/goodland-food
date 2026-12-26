/**
 * Meta App 憑證（Neon DB）
 *
 * ⭐ 2026-12-26 新增。
 *
 * 為什麼要有這一層
 * --------------
 * OAuth callback 跑在 Vercel serverless → 換 token 需要 `FB_APP_ID` + `FB_APP_SECRET`。
 * 只放 Vercel 環境變數的話：
 *   - Vercel 沒設那兩個變數 → callback 回「缺少必要的環境變數」→ 授權鏈整條死掉
 *     （2026-12-26 實測：Isaac 點完授權跳回來看到的就是這個錯誤）
 *   - Isaac 還得自己進 Vercel 後台貼憑證 → 多一道人工步驟
 *
 * 放 DB 之後：
 *   - callback 直接讀 DB → **Vercel 不需要設定任何 env**
 *   - 本機 dispatcher 也讀同一份 → 兩邊一致
 *
 * 判定順序
 * --------
 *   1. 環境變數（`FB_APP_ID` / `FB_APP_SECRET` / ...）—— 保留既有行為，最優先
 *   2. DB 的 `meta_app_credentials`（purpose='facebook'）
 *
 * ⚠️ 安全紅線
 *   - App secret 值**不可**出現在 log / API 回應 / 錯誤訊息裡
 *   - 一律 INSERT / UPDATE，不做 DELETE
 *   - 這支表只放 App 層級憑證，不放任何人的登入密碼或 session
 */

import { pool } from '@/lib/db';

export type AppCredentialPurpose = 'facebook' | 'threads' | 'instagram';

export interface MetaAppCredential {
  purpose: AppCredentialPurpose;
  clientId: string;
  clientSecret: string;
  /** Facebook Login for Business 的 configuration id（可為 null） */
  configId: string | null;
  label: string | null;
}

export interface SaveAppCredentialInput {
  purpose: AppCredentialPurpose;
  clientId: string;
  clientSecret: string;
  configId?: string | null;
  label?: string | null;
}

export interface SaveAppCredentialResult {
  ok: boolean;
  purpose?: string;
  error?: string;
}

/**
 * 寫入（或更新）一組 App 憑證。
 *
 * 用 `ON CONFLICT ... DO UPDATE` → 同一用途只留最新一筆。
 */
export async function saveMetaAppCredential(
  input: SaveAppCredentialInput
): Promise<SaveAppCredentialResult> {
  const clientId = input.clientId?.trim();
  const clientSecret = input.clientSecret?.trim();

  if (!clientId || !clientSecret) {
    return {
      ok: false,
      error: '缺少必要參數（需要 clientId 與 clientSecret）',
    };
  }

  try {
    await pool.query(
      `
      INSERT INTO meta_app_credentials
        (purpose, client_id, client_secret, config_id, label)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (purpose)
      DO UPDATE SET
        client_id    = EXCLUDED.client_id,
        client_secret= EXCLUDED.client_secret,
        config_id    = EXCLUDED.config_id,
        label        = EXCLUDED.label,
        updated_at   = NOW()
      `,
      [
        input.purpose,
        clientId,
        clientSecret,
        input.configId?.trim() || null,
        input.label?.trim() || null,
      ]
    );

    return { ok: true, purpose: input.purpose };
  } catch (e) {
    return {
      ok: false,
      error: `寫入失敗：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * 讀取某用途的 App 憑證。
 */
export async function getMetaAppCredential(
  purpose: AppCredentialPurpose
): Promise<MetaAppCredential | null> {
  try {
    const res = await pool.query(
      `
      SELECT purpose, client_id, client_secret, config_id, label
      FROM meta_app_credentials
      WHERE purpose = $1
      LIMIT 1
      `,
      [purpose]
    );
    const row = res.rows?.[0];
    if (!row) return null;

    return {
      purpose: row.purpose,
      clientId: row.client_id,
      clientSecret: row.client_secret,
      configId: row.config_id ?? null,
      label: row.label ?? null,
    };
  } catch {
    // DB 讀不到（例如本機沒 DATABASE_URL）→ 回 null，走環境變數
    return null;
  }
}

/**
 * ⭐ 取得 Facebook App 憑證（含 config_id）。
 *
 * 判定順序：環境變數 → DB。
 *
 * ⚠️ 這是 `exchangeOAuthCode()` 用的主要入口 —— 讓 Vercel 不必設定 env。
 */
export async function resolveFacebookAppCredentials(): Promise<{
  clientId: string | null;
  clientSecret: string | null;
  configId: string | null;
  source: 'env' | 'db' | null;
}> {
  const envId = process.env.FB_APP_ID ?? process.env.META_FB_APP_ID;
  const envSecret = process.env.FB_APP_SECRET;
  const envConfig =
    process.env.META_FB_CONFIG_ID ?? process.env.FB_CONFIG_ID ?? null;

  if (envId && envSecret) {
    return {
      clientId: envId,
      clientSecret: envSecret,
      configId: envConfig,
      source: 'env',
    };
  }

  try {
    const cred = await getMetaAppCredential('facebook');
    if (cred) {
      return {
        clientId: cred.clientId,
        clientSecret: cred.clientSecret,
        configId: cred.configId ?? envConfig,
        source: 'db',
      };
    }
  } catch {
    // 讀不到 → 往下走
  }

  return {
    clientId: envId ?? null,
    clientSecret: envSecret ?? null,
    configId: envConfig,
    source: null,
  };
}

/**
 * ⭐ 取得 Instagram App 憑證（含 config_id）。
 *
 * IG 的 use case configuration 是獨立的（config_id 1076736232106776），
 * 但 client_id / client_secret 跟 FB 同一組 App → 讀不到就退回 FB 的。
 */
export async function resolveInstagramAppCredentials(): Promise<{
  clientId: string | null;
  clientSecret: string | null;
  configId: string | null;
  source: 'env' | 'db' | null;
}> {
  try {
    const cred = await getMetaAppCredential('instagram');
    if (cred) {
      return {
        clientId: cred.clientId,
        clientSecret: cred.clientSecret,
        configId: cred.configId,
        source: 'db',
      };
    }
  } catch {
    // 讀不到 → 往下走
  }

  const fb = await resolveFacebookAppCredentials();
  return {
    clientId: fb.clientId,
    clientSecret: fb.clientSecret,
    configId: fb.configId,
    source: fb.source,
  };
}

/**
 * ⭐ 取得 Threads App 憑證（含 config_id）。
 */
export async function resolveThreadsAppCredentials(): Promise<{
  clientId: string | null;
  clientSecret: string | null;
  configId: string | null;
  source: 'env' | 'db' | null;
}> {
  const envId = process.env.THREADS_APP_ID;
  const envSecret = process.env.THREADS_APP_SECRET;

  if (envId && envSecret) {
    return {
      clientId: envId,
      clientSecret: envSecret,
      configId: process.env.META_FB_CONFIG_ID ?? process.env.FB_CONFIG_ID ?? null,
      source: 'env',
    };
  }

  try {
    const cred = await getMetaAppCredential('threads');
    if (cred) {
      return {
        clientId: cred.clientId,
        clientSecret: cred.clientSecret,
        configId:
          cred.configId ??
          process.env.META_FB_CONFIG_ID ??
          process.env.FB_CONFIG_ID ??
          null,
        source: 'db',
      };
    }
  } catch {
    // 讀不到 → 往下走
  }

  return {
    clientId: envId ?? null,
    clientSecret: envSecret ?? null,
    configId: process.env.META_FB_CONFIG_ID ?? process.env.FB_CONFIG_ID ?? null,
    source: null,
  };
}
