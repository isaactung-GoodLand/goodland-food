-- 甘田社群審核台：可編輯素材（圖片）
--
-- 設計說明
--   為什麼圖片存 DB 而不是 public/ 或 Vercel Blob：
--   1. public/ 是 build-time 靜態檔 → runtime 寫不進 Vercel 部署，
--      要讓 Isaac 從瀏覽器直接換圖，必須有一個 runtime 可寫的儲存。
--   2. 專案沒有 Vercel Blob / S3 憑證 → 不能依賴外部服務。
--   3. Neon 單列可存 1MB+（實測 1MB bytea 寫入成功），
--      社群配圖 1024×1024 實測 180–450KB，綽綽有餘。
--
--   ⚠️ 紅線：一律 INSERT，不做 DELETE（審計軌跡保留）。
--      素材本體用 id 當 URL（/api/social/media/<id>），不用檔名 → 無路徑穿越風險。

CREATE TABLE IF NOT EXISTS social_media_assets (
  id          SERIAL      PRIMARY KEY,
  filename    TEXT        NOT NULL,
  mime_type   TEXT        NOT NULL,
  size_bytes  INTEGER     NOT NULL DEFAULT 0,
  data        BYTEA       NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_social_media_assets_created
  ON social_media_assets (created_at);
