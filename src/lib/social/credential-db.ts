/**
 * 社群發布憑證儲存（Neon DB）
 *
 * ⭐ 2026-12-26 新增。
 *
 * 為什麼要有這一層
 * --------------
 * Meta 的 access token 是「授權之後才換得到」的，而且會過期。
 * 只放 Vercel 環境變數的話：
 *   - 每換一次 token，都要 Isaac 手動進 Vercel 後台貼一次 → 很煩
 *   - 本機 cron dispatcher 也要另外設定一份 → 兩邊容易不一致
 *
 * 放 DB 之後：
 *   - OAuth callback（Vercel serverless）拿到 code → 換 token → 直接寫進 DB
 *   - 本機 dispatcher → 從 DB 讀 token → 發布
 *   - Isaac 只要點一次「開始授權」，整條路就通了
 *
 * 判定順序（與 `target-account.ts` 一致）
 *   1. DB 的 social_credentials（最新一筆該平台的 publish 憑證）
 *   2. 環境變數（保留既有 fallback，讓舊設定仍能跑）
 *
 * ⚠️ 安全紅線
 *   - token 值**不可**出現在 log / API 回應 / 錯誤訊息裡
 *   - 一律 INSERT / UPDATE，不做 DELETE
 *   - 不存任何人的 email、密碼或 session
 */

import { pool } from '@/lib/db';

export type CredentialPlatform = 'facebook' | 'instagram' | 'threads';
export type CredentialPurpose = 'publish' | 'read';

export interface SocialCredential {
  platform: CredentialPlatform;
  purpose: CredentialPurpose;
  accountId: string;
  accountName: string | null;
  accessToken: string;
  /** 到期時間；null = 永不過期 */
  expiresAt: Date | null;
  scopes: string[] | null;
  updatedAt: Date;
}

export interface SaveCredentialInput {
  platform: CredentialPlatform;
  purpose?: CredentialPurpose;
  accountId: string;
  accountName?: string | null;
  accessToken: string;
  /** 到期時間（ISO 字串或 Date）；null = 永不過期 */
  expiresAt?: string | Date | null;
  scopes?: string[] | null;
}

export interface SaveCredentialResult {
  ok: boolean;
  platform?: string;
  accountId?: string;
  error?: string;
}

/**
 * 寫入（或更新）一筆發布憑證。
 *
 * 用 `ON CONFLICT ... DO UPDATE` → 同一平台+用途+帳號只留最新一筆，
 * 這是 UPDATE 語意（保留 updated_at 審計），不是 DELETE。
 */
export async function saveSocialCredential(
  input: SaveCredentialInput
): Promise<SaveCredentialResult> {
  const purpose: CredentialPurpose = input.purpose ?? 'publish';
  const token = input.accessToken?.trim();
  const accountId = input.accountId?.trim();

  if (!token || !accountId) {
    return {
      ok: false,
      error: `缺少必要參數（需要 accountId 與 accessToken）`,
    };
  }

  const expiresAt =
    input.expiresAt === null || input.expiresAt === undefined
      ? null
      : input.expiresAt instanceof Date
        ? input.expiresAt.toISOString()
        : input.expiresAt;

  const scopes = input.scopes?.length ? input.scopes.join(',') : null;

  try {
    await pool.query(
      `
      INSERT INTO social_credentials
        (platform, purpose, account_id, account_name, access_token, expires_at, scopes)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (platform, purpose, account_id)
      DO UPDATE SET
        account_name  = EXCLUDED.account_name,
        access_token  = EXCLUDED.access_token,
        expires_at    = EXCLUDED.expires_at,
        scopes        = EXCLUDED.scopes,
        updated_at    = NOW()
      `,
      [
        input.platform,
        purpose,
        accountId,
        input.accountName ?? null,
        token,
        expiresAt,
        scopes,
      ]
    );

    return { ok: true, platform: input.platform, accountId };
  } catch (e) {
    return {
      ok: false,
      error: `寫入失敗：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * 讀取某平台的發布憑證。
 *
 * @param platform 平台
 * @param purpose 用途（預設 publish）
 * @param accountId 指定帳號；不給 = 取該平台最新一筆
 */
export async function getSocialCredential(
  platform: CredentialPlatform,
  purpose: CredentialPurpose = 'publish',
  accountId?: string | null
): Promise<SocialCredential | null> {
  try {
    const params: unknown[] = [platform, purpose];
    let sql = `
      SELECT platform, purpose, account_id, account_name, access_token,
             expires_at, scopes, updated_at
      FROM social_credentials
      WHERE platform = $1 AND purpose = $2
    `;
    if (accountId) {
      params.push(accountId);
      sql += ` AND account_id = $3`;
    }
    sql += ` ORDER BY updated_at DESC LIMIT 1`;

    const res = await pool.query(sql, params);
    const row = res.rows?.[0];
    if (!row) return null;

    return {
      platform: row.platform,
      purpose: row.purpose,
      accountId: row.account_id,
      accountName: row.account_name ?? null,
      accessToken: row.access_token,
      expiresAt: row.expires_at ? new Date(row.expires_at) : null,
      scopes: row.scopes ? String(row.scopes).split(',').filter(Boolean) : null,
      updatedAt: new Date(row.updated_at),
    };
  } catch {
    // DB 連不上（例如本機沒 DATABASE_URL）→ 回 null，走環境變數 fallback
    return null;
  }
}

/**
 * 憑證是否還有效。
 *
 * ⚠️ Meta 的 long-lived token 回 `expires_at = 0` → 代表**永不過期**。
 *    這裡對應成 expiresAt = null。
 */
export function isCredentialValid(
  cred: SocialCredential | null,
  now: Date = new Date()
): boolean {
  if (!cred) return false;
  if (!cred.expiresAt) return true; // 永不過期
  return cred.expiresAt.getTime() > now.getTime();
}

/**
 * 一次取得三平台的發布憑證（給 dispatcher 用）。
 */
export async function getAllPublishCredentials(): Promise<
  Partial<Record<CredentialPlatform, SocialCredential>>
> {
  const platforms: CredentialPlatform[] = [
    'facebook',
    'instagram',
    'threads',
  ];
  const out: Partial<Record<CredentialPlatform, SocialCredential>> = {};

  const results = await Promise.all(
    platforms.map(async (p) => {
      const cred = await getSocialCredential(p, 'publish');
      return [p, cred] as const;
    })
  );

  for (const [p, cred] of results) {
    if (cred && isCredentialValid(cred)) out[p] = cred;
  }
  return out;
}
