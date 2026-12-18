#!/usr/bin/env node
/**
 * 甘田 LINE 客服 — handoff 通知撈取器
 *
 * 從 Neon（chat_handoffs）撈出「答不了、需要人工」的問題，
 * 送到 Isaac 的 Telegram，並把該筆標記為已通知（UPDATE，不 DELETE）。
 *
 * 執行方式：
 *   node scripts/chat-handoff-notify.mjs            # 撈取並送 Telegram
 *   node scripts/chat-handoff-notify.mjs --dry-run  # 只印出，不送、不標記
 *
 * 環境變數（從 profile 的 .env 讀，不進版控）：
 *   DATABASE_URL
 *   TELEGRAM_BOT_TOKEN / HERMES_TELEGRAM_BOT_TOKEN
 *   TELEGRAM_CHAT_ID
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── 讀 .env（可疊加多個來源）──────────────────────────────
function loadEnvFile(f) {
  if (!f || !fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/i);
    if (!m) continue;
    let v = m[2].trim().replace(/^["']|["']$/g, '');
    if (v.startsWith('\\')) v = v.slice(1);
    if (!process.env[m[1]]) process.env[m[1]] = v;
  }
}

function loadEnv() {
  const home = process.env.HOME || '/home/ihermes';
  const files = [
    // 專案自己的 .env.local（DATABASE_URL 在這裡）
    path.join(__dirname, '..', '.env.local'),
    path.join(__dirname, '..', '.env'),
    // secretary profile（TELEGRAM_BOT_TOKEN 在這裡）
    path.join(home, '.hermes', 'profiles', 'secretary', '.env'),
  ];
  if (process.env.SECRETARY_ENV_FILE) {
    files.unshift(process.env.SECRETARY_ENV_FILE);
  }
  for (const f of files) loadEnvFile(f);
}
loadEnv();

const DRY = process.argv.includes('--dry-run');

const DB_URL = process.env.DATABASE_URL;
const TOKEN =
  process.env.TELEGRAM_BOT_TOKEN || process.env.HERMES_TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

if (!DB_URL) {
  console.error('缺 DATABASE_URL');
  process.exit(2);
}

// ── DB（用 @neondatabase/serverless，專案既有依賴）────────
let pg;
try {
  pg = await import('@neondatabase/serverless');
} catch {
  console.error('缺 @neondatabase/serverless，請在專案目錄執行 npm install');
  process.exit(2);
}

const client = new pg.Client({ connectionString: DB_URL });
await client.connect();

const { rows } = await client.query(
  `SELECT id, channel, sender_id, question, reason, reason_text, intent,
          kb_question, kb_source, kb_score, transcript, created_at
     FROM chat_handoffs
    WHERE status = 'pending'
    ORDER BY created_at ASC
    LIMIT 20`,
);

if (rows.length === 0) {
  // ⭐ 沒事發生 → 什麼都不輸出（watchdog 模式，避免雜訊）
  await client.end();
  process.exit(0);
}

// ── 組訊息 ──────────────────────────────────────────────────
const REASON_LABEL = {
  wholesale: '報價/大量/代理（需人工確認）',
  complaint: '客訴',
  support: '訂單/物流/付款（需查系統）',
  kb_miss: '知識庫查不到',
  no_contact_info: '待確認',
};

function fmt(r) {
  const ts = r.created_at instanceof Date
    ? r.created_at.toISOString().slice(0, 16).replace('T', ' ')
    : String(r.created_at).slice(0, 16).replace('T', ' ');
  const label = REASON_LABEL[r.reason] || r.reason;
  const lines = [
    `🔔 LINE 客服需人工處理（${r.channel}）`,
    ``,
    `問題：${r.question}`,
    `分類：${label}`,
  ];
  if (r.kb_question) {
    lines.push(`KB 最接近：${r.kb_question}（score ${r.kb_score}）`);
  }
  if (r.kb_source) lines.push(`來源：${r.kb_source}`);
  let turns = [];
  try {
    const p = JSON.parse(r.transcript);
    if (Array.isArray(p)) turns = p;
  } catch {}
  if (turns.length > 1) {
    lines.push(``, `對話紀錄：`);
    turns.forEach((t, i) => lines.push(`  ${i + 1}. ${t}`));
  }
  lines.push(``, `客戶 ID：${r.sender_id}　時間：${ts}　#${r.id}`);
  return lines.join('\n');
}

// ── 遞送策略（兩種，擇一）──────────────────────────────
// (A) 有 TELEGRAM_CHAT_ID → 腳本自己打 Telegram API（適合本機 cron 直送）
// (B) 沒有 → 把訊息印到 stdout，由 Hermes cron 的 deliver 機制遞送
//     （首選：不需要在這支腳本裡存 chat id，也不碰憑證）

const messages = rows.map(fmt);

if (DRY) {
  console.log(messages.join('\n\n---\n\n'));
  await client.end();
  process.exit(0);
}

let sentIds = [];

if (TOKEN && CHAT_ID) {
  for (let i = 0; i < rows.length; i++) {
    const text = messages[i];
    try {
      const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: CHAT_ID,
          text,
          disable_web_page_preview: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        console.error(`Telegram 送出失敗: HTTP ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
        continue;
      }
      sentIds.push(rows[i].id);
    } catch (e) {
      console.error(`Telegram 送出例外: ${String(e)}`);
    }
  }
  if (sentIds.length > 0) {
    await client.query(
      `UPDATE chat_handoffs SET status = 'notified', notified_at = NOW()
        WHERE id = ANY($1::int[])`,
      [sentIds],
    );
  }
  await client.end();
  console.error(`已送出 ${sentIds.length}/${rows.length} 筆 handoff 通知`);
  process.exit(0);
}

// (B) stdout 模式
await client.end();
// stdout：只放要送給 Isaac 的訊息本體（cron 會逐字遞送）
console.log(messages.join('\n\n──────────\n\n'));
// 標記已通知寫在 stderr 之外的第二次 DB 連線（避免把 log 混進 stdout）
const c2 = new pg.Client({ connectionString: DB_URL });
await c2.connect();
await c2.query(
  `UPDATE chat_handoffs SET status = 'notified', notified_at = NOW()
    WHERE id = ANY($1::int[])`,
  [rows.map((r) => r.id)],
);
await c2.end();
