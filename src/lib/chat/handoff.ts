/**
 * 甘田 AI 客服 — 人工升級（handoff）與對話狀態
 *
 * 資料表
 * ------
 * chat_sessions   每個 LINE 使用者的客服狀態（連續未命中次數、對話摘要）
 * chat_handoffs   需要人工處理的問題（← 這就是「回傳給 Isaac」的來源）
 *
 * 設計
 * ----
 * - 不寫死 Telegram token 在程式裡。handoff 寫進 DB，
 *   由 secretary profile 的 cron 腳本撈出後送到 Isaac 的 Telegram。
 *   → 憑證留在 profile 的 .env，不進版控、也不進 Vercel runtime。
 * - handoff 一律 INSERT，不 UPDATE/DELETE（對齊「禁刪除」紅線）。
 */

import { pool } from '@/lib/db';

export type HandoffReason =
  | 'wholesale'
  | 'complaint'
  | 'support'
  | 'kb_miss'
  | 'no_contact_info';

export interface HandoffInput {
  channel: string;
  senderId: string;
  question: string;
  reason: HandoffReason;
  reasonText: string;
  intent: string;
  kbQuestion: string | null;
  kbSource: string | null;
  kbScore: number;
  transcript: string[];
}

export async function ensureChatTables(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      channel        TEXT NOT NULL,
      sender_id      TEXT NOT NULL,
      miss_count     INTEGER NOT NULL DEFAULT 0,
      turns          TEXT NOT NULL DEFAULT '[]',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (channel, sender_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_handoffs (
      id             SERIAL PRIMARY KEY,
      channel        TEXT NOT NULL,
      sender_id      TEXT NOT NULL,
      question       TEXT NOT NULL,
      reason         TEXT NOT NULL,
      reason_text    TEXT NOT NULL,
      intent         TEXT,
      kb_question    TEXT,
      kb_source      TEXT,
      kb_score       NUMERIC(6, 3) NOT NULL DEFAULT 0,
      transcript     TEXT NOT NULL DEFAULT '[]',
      status         TEXT NOT NULL DEFAULT 'pending',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notified_at    TIMESTAMPTZ
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chat_handoffs_status
      ON chat_handoffs (status, created_at)
  `);
}

// ─────────────────────────────────────────────────────────────
// 對話狀態
// ─────────────────────────────────────────────────────────────

export interface SessionState {
  missCount: number;
  turns: string[];
}

export async function getSession(
  channel: string,
  senderId: string,
): Promise<SessionState> {
  try {
    const { rows } = await pool.query(
      `SELECT miss_count, turns FROM chat_sessions
        WHERE channel = $1 AND sender_id = $2`,
      [channel, senderId],
    );
    if (rows.length === 0) return { missCount: 0, turns: [] };
    const r = rows[0];
    let turns: string[] = [];
    try {
      const parsed = JSON.parse(r.turns);
      if (Array.isArray(parsed)) turns = parsed;
    } catch {
      turns = [];
    }
    return { missCount: Number(r.miss_count) || 0, turns };
  } catch (e) {
    console.error('[chat] 讀取 session 失敗:', String(e));
    return { missCount: 0, turns: [] };
  }
}

/**
 * 更新對話狀態。
 * - hit=true  → miss_count 歸零（答上了就重新開始數）
 * - hit=false → miss_count +1
 */
export async function updateSession(
  channel: string,
  senderId: string,
  question: string,
  hit: boolean,
): Promise<SessionState> {
  const cur = await getSession(channel, senderId);
  const turns = [...cur.turns, question].slice(-10);
  const miss = hit ? 0 : cur.missCount + 1;

  try {
    await pool.query(
      `INSERT INTO chat_sessions (channel, sender_id, miss_count, turns, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (channel, sender_id) DO UPDATE
         SET miss_count = EXCLUDED.miss_count,
             turns = EXCLUDED.turns,
             updated_at = NOW()`,
      [channel, senderId, miss, JSON.stringify(turns)],
    );
  } catch (e) {
    console.error('[chat] 更新 session 失敗:', String(e));
  }
  return { missCount: miss, turns };
}

// ─────────────────────────────────────────────────────────────
// Handoff
// ─────────────────────────────────────────────────────────────

/**
 * 建立一筆人工升級紀錄。
 * 回傳 handoff id 給呼叫端（方便之後標記已通知）。
 */
export async function createHandoff(input: HandoffInput): Promise<number | null> {
  try {
    const { rows } = await pool.query(
      `INSERT INTO chat_handoffs
         (channel, sender_id, question, reason, reason_text, intent,
          kb_question, kb_source, kb_score, transcript)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id`,
      [
        input.channel,
        input.senderId,
        input.question,
        input.reason,
        input.reasonText,
        input.intent,
        input.kbQuestion,
        input.kbSource,
        input.kbScore,
        JSON.stringify(input.transcript),
      ],
    );
    return rows.length > 0 ? Number(rows[0].id) : null;
  } catch (e) {
    console.error('[chat] 建立 handoff 失敗:', String(e));
    return null;
  }
}

export interface HandoffRow {
  id: number;
  channel: string;
  sender_id: string;
  question: string;
  reason: string;
  reason_text: string;
  intent: string | null;
  kb_question: string | null;
  kb_source: string | null;
  kb_score: number;
  transcript: string[];
  created_at: string;
}

/**
 * 撈出尚未通知 Isaac 的 handoff。
 * 只讀不刪（紅線：CRM 禁 DELETE）。
 */
export async function listPendingHandoffs(limit = 20): Promise<HandoffRow[]> {
  const { rows } = await pool.query(
    `SELECT id, channel, sender_id, question, reason, reason_text, intent,
            kb_question, kb_source, kb_score, transcript, created_at
       FROM chat_handoffs
      WHERE status = 'pending'
      ORDER BY created_at ASC
      LIMIT $1`,
    [limit],
  );
  return rows.map((r: any) => ({
    id: Number(r.id),
    channel: r.channel,
    sender_id: r.sender_id,
    question: r.question,
    reason: r.reason,
    reason_text: r.reason_text,
    intent: r.intent,
    kb_question: r.kb_question,
    kb_source: r.kb_source,
    kb_score: Number(r.kb_score),
    transcript: safeParse(r.transcript),
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** 標記為已通知（UPDATE，不 DELETE）。 */
export async function markNotified(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await pool.query(
    `UPDATE chat_handoffs
        SET status = 'notified', notified_at = NOW()
      WHERE id = ANY($1::int[])`,
    [ids],
  );
}

function safeParse(v: unknown): string[] {
  if (Array.isArray(v)) return v as string[];
  try {
    const p = JSON.parse(String(v));
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}
