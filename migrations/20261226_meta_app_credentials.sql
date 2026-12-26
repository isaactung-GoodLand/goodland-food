-- 甘田 Meta App 憑證（client_id / client_secret / config_id）
--
-- 設計說明
--   為什麼要存 DB 而不是只放 Vercel 環境變數：
--   1. OAuth callback 跑在 Vercel serverless → 換 token 需要 FB_APP_ID + FB_APP_SECRET。
--      只放 Vercel env 的話，Vercel 沒設那兩個變數時整條授權鏈會死
--      （實測回「缺少必要的環境變數」）。
--   2. 放 DB → callback 直接讀，**Vercel 不需要設定任何 env**，
--      Isaac 也不必再進 Vercel 後台貼憑證。
--   3. 這兩組值不是「人的憑證」，是 App 的公開 id + App secret
--      （App secret 是 App 層級的密鑰，不綁任何個人帳號）。
--
-- ⚠️ 安全紅線
--   - 一律 INSERT / UPDATE，不做 DELETE（審計軌跡保留）。
--   - 這支表**只放 App 層級憑證**，不放任何人的登入密碼或 session。
--   - App secret 值不進 log、不進 API 回應。

CREATE TABLE IF NOT EXISTS meta_app_credentials (
  id          SERIAL      PRIMARY KEY,
  -- 用途標籤：'facebook' / 'threads' / 'instagram'
  purpose     TEXT        NOT NULL,
  -- App 的 client_id（數字字串）
  client_id   TEXT        NOT NULL,
  -- App secret
  client_secret TEXT      NOT NULL,
  -- Facebook Login for Business 的 use case configuration id
  -- （換 token 時必須帶，否則回 Invalid Scopes）
  config_id   TEXT,
  -- 顯示用
  label       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一用途只保留最新一筆（UPDATE 語意）
CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_app_credentials_purpose
  ON meta_app_credentials (purpose);

CREATE INDEX IF NOT EXISTS idx_meta_app_credentials_label
  ON meta_app_credentials (label);
