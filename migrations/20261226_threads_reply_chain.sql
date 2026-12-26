-- 2026-12-26：Threads 回覆鏈（自回串加速）
--
-- 目的：
--   實作「發布後 90 秒自回串」與「30 分鐘後再回一則」的爆款策略
--   （來源：workspace/threads-viral-playbook.md §2.3 / §6，2026-12-25 研究）
--
-- 設計：
--   reply_after_seconds  = 相對「主貼發布時間」的延遲秒數
--                        （90 = 發布後 90 秒、1800 = 30 分鐘）
--   reply_to_job_id     = 指向主貼的那筆 job（既有欄位）
--
--   兩者搭配 → dispatcher 取件時算出該筆回覆的實際時間。
--
-- ⚠️ 只做 UPDATE/INSERT 語意，不含 DELETE。
-- ⚠️ content_type 增加 'reply' → 審核台要能分辨回覆與主貼。

-- ── 1. 讓 content_type 能標示回覆 ──
-- （不改 enum 結構：content_type 是 text，不需要 constraint）

-- ── 2. 回覆延遲秒數 ──
ALTER TABLE social_publish_jobs
  ADD COLUMN IF NOT EXISTS reply_after_seconds integer;

COMMENT ON COLUMN social_publish_jobs.reply_after_seconds IS
  '回覆延遲秒數（相對主貼發布時間）。90 = 發布後 90 秒自回串；1800 = 30 分鐘後再回一則。NULL = 主貼或非延遲回覆。';

-- ── 3. 回覆的內容來源（文青風）──
-- 讓回覆可以指定用哪一段「補充」文字，避免整則複製貼文
ALTER TABLE social_publish_jobs
  ADD COLUMN IF NOT EXISTS reply_style text;

COMMENT ON COLUMN social_publish_jobs.reply_style IS
  '回覆風格：supplement = 補充主文沒說完的；reflect = 換個角度重述。文青風敘述。';

-- ── 4. 索引：讓 dispatcher 快速找出「該回覆的主貼」 ──
CREATE INDEX IF NOT EXISTS idx_publish_jobs_reply_to
  ON social_publish_jobs (reply_to_job_id);

-- ── 5. 索引：待發布的回覆（reply_after_seconds 有值的）──
CREATE INDEX IF NOT EXISTS idx_publish_jobs_reply_pending
  ON social_publish_jobs (scheduled_for)
  WHERE reply_after_seconds IS NOT NULL;
