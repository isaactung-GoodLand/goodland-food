-- 甘田社群：內容群組（三平台同內容一次核准）
--
-- ⭐ 2026-12-27 Isaac：
--   「能不能則貼文用在三個平台，如果可以請把三個平台做成勾選來選擇就好了，
--     不用同一個內容被核准三次」
--
-- 設計
-- ----
-- 同一則內容要發 Threads / Facebook / Instagram 三個平台時，
-- 原本會建立**三筆獨立 job** → 審核台要按三次核准、排三次時間。
--
-- → 改成：同一則內容的三筆 job 共用一個 content_group_id，
--    審核台把同一 group 的三筆合成**一張卡片**，平台用勾選框切換。
--
-- ⚠️ 為什麼要 DB 欄位而不是「靠 caption 相同」來分組？
--    1. caption 相同不代表是同一則內容（不同日期可能撞文案）
--    2. group 需要能「原子更新」（一次核准三筆 → 要能查 group 的所有 job）
--    3. content_signature 已經存在，但它是「去重」用的
--       （同平台同帳號同簽章擋），而 group 是「同內容多平台」的另一個維度
--       → 兩者用途不同，各自保存。
--
-- ⚠️ 紅線：一律 UPDATE / INSERT，不做 DELETE。
--
-- 欄位
-- ----
--   content_group_id  TEXT    群組識別碼（同一則內容的三平台 job 共用）
--                         NULL = 單一平台貼文（沒有群組概念）
--
--   產生方式：建立第一筆時用短簽章當 group id，後續同群組的 job 用同一個值。
--   → 冪等：同一則內容重建時 group id 相同 → 不會產生新群組。

ALTER TABLE social_publish_jobs
  ADD COLUMN IF NOT EXISTS content_group_id TEXT;

-- 查 group 的所有 job（一次核准三平台）→ 需要快速撈出
CREATE INDEX IF NOT EXISTS idx_social_jobs_group
  ON social_publish_jobs (content_group_id)
  WHERE content_group_id IS NOT NULL;

-- 審核台依 group 分組時用
CREATE INDEX IF NOT EXISTS idx_social_jobs_group_status
  ON social_publish_jobs (content_group_id, status)
  WHERE content_group_id IS NOT NULL;

COMMENT ON COLUMN social_publish_jobs.content_group_id IS
  '內容群組識別碼：同一則內容發多平台時，三筆 job 共用同一值（審核台合成一張卡片、三平台勾選一次核准）。NULL = 單一平台貼文。';

-- ─────────────────────────────────────────────────────────────
-- Rollback
--   ALTER TABLE social_publish_jobs DROP COLUMN IF EXISTS content_group_id;
--   DROP INDEX IF EXISTS idx_social_jobs_group;
--   DROP INDEX IF EXISTS idx_social_jobs_group_status;
-- ─────────────────────────────────────────────────────────────
