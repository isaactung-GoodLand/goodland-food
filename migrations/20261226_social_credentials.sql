-- 甘田社群憑證儲存（Meta access token）
--
-- 設計說明
--   為什麼要存 DB 而不是只放環境變數：
--   1. Meta 的 access token 是「授權後換來的」，會過期或需要重新授權。
--      只放 Vercel env → 每次換 token 都要 Isaac 手動進後台設定。
--   2. 放 DB → OAuth callback（Vercel serverless）可以直接寫入，
--      本機 dispatcher 也能讀到 → 「點一次授權，全自動生效」。
--   3. Neon 是甘田唯一的 runtime 可寫儲存（Vercel 部署不能寫 public/）。
--
-- ⚠️ 安全紅線
--   - 一律 INSERT / UPDATE，不做 DELETE（審計軌跡保留）。
--   - 只存 token 本體與到期資訊，**不存** user 的 email 等個資。
--   - token 值不進 log、不進 API 回應（讀取端點不回傳值）。
--
-- ⚠️ 與既有 auth_tables 的關係
--   本表只放「第三方平台發布權杖」，不放任何人的登入憑證。
--   管理者的 session 仍在 admin_sessions（cookie）。

CREATE TABLE IF NOT EXISTS social_credentials (
  id           SERIAL      PRIMARY KEY,
  -- 平台：facebook / instagram / threads
  platform     TEXT        NOT NULL,
  -- 用途：'publish'（發布）/ 'read'（讀取 inbox）
  purpose      TEXT        NOT NULL DEFAULT 'publish',
  -- 目標帳號 id：Page id / IG User ID / Threads user id
  account_id   TEXT        NOT NULL,
  -- 帳號顯示名（顯示用，非機密）
  account_name TEXT,
  -- access token（本體）
  access_token TEXT        NOT NULL,
  -- 到期時間；NULL = 永不過期（Meta 的 long-lived token expires_at=0）
  expires_at   TIMESTAMPTZ,
  -- 該 token 擁有的 scope（逗號分隔，方便稽核）
  scopes       TEXT,
  -- 建立/更新時間
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一平台 + 用途 + 帳號只保留最新一筆（UPDATE 語意，不累積）
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_credentials_unique
  ON social_credentials (platform, purpose, account_id);

CREATE INDEX IF NOT EXISTS idx_social_credentials_platform
  ON social_credentials (platform);
