-- 甘田 LINE AI 客服：對話狀態 + 人工升級（handoff）表
--
-- 設計說明
--   chat_sessions  每個通道使用者的客服狀態（連續未命中次數 + 對話摘要）
--   chat_handoffs  需要人工處理的問題 → 這是「回傳給 Isaac」的來源
--
--   ⚠️ 紅線：handoff 一律 INSERT，狀態用 UPDATE（notified），
--      不做 DELETE。

CREATE TABLE IF NOT EXISTS chat_sessions (
  channel        TEXT        NOT NULL,
  sender_id      TEXT        NOT NULL,
  miss_count     INTEGER     NOT NULL DEFAULT 0,
  turns          TEXT        NOT NULL DEFAULT '[]',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel, sender_id)
);

CREATE TABLE IF NOT EXISTS chat_handoffs (
  id             SERIAL      PRIMARY KEY,
  channel        TEXT        NOT NULL,
  sender_id      TEXT        NOT NULL,
  question       TEXT        NOT NULL,
  reason         TEXT        NOT NULL,
  reason_text    TEXT        NOT NULL,
  intent         TEXT,
  kb_question    TEXT,
  kb_source      TEXT,
  kb_score       NUMERIC(6, 3) NOT NULL DEFAULT 0,
  transcript     TEXT        NOT NULL DEFAULT '[]',
  status         TEXT        NOT NULL DEFAULT 'pending',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notified_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_chat_handoffs_status
  ON chat_handoffs (status, created_at);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated
  ON chat_sessions (updated_at);
