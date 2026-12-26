-- 內容去重簽章（content_signature）
--
-- ⭐ 2026-12-26：Isaac 指示「在貼文及回應前先確認是否已貼過」。
--
-- 為什麼需要
--   甘田的內容有四條路徑會重複送出同一則：
--     1. 內容池每天被排程抽（threads-daily-schedule.ts）
--     2. 週五批次產生下週內容 → 與每日排程可能抽到同一則
--     3. 回覆鏈（90 秒自回串 + 30 分鐘再回）
--     4. 人工重跑 dispatcher / 手動重貼
--
--   → Threads 實測：一天超過 3 則會被判定垃圾內容（掉 67%）
--     重複不只是難看，會直接傷帳號。
--
-- 設計
--   content_signature = SHA256(正規化文字 + 排序去重後的媒體清單) 的前 16 碼
--   - 用「短簽章」而不是全文比對 → 有索引、查詢快
--   - 唯一鍵留 (platform, target_account_id, content_type) 之外的寬鬆度
--     （同一則內容在不同帳號可以各發一次 → 不同平台也可以）
--
-- ⚠️ 只新增欄位與索引，不刪任何資料。

ALTER TABLE social_publish_jobs
  ADD COLUMN IF NOT EXISTS content_signature VARCHAR(16);

-- 查詢用索引：同一帳號的簽章比對
CREATE INDEX IF NOT EXISTS idx_social_jobs_signature
  ON social_publish_jobs (platform, target_account_id, content_signature);

COMMENT ON COLUMN social_publish_jobs.content_signature IS
  'SHA256(正規化文字+媒體清單) 前 16 碼；用於貼文/回應前確認是否已貼過';
