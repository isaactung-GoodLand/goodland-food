/**
 * LINE Messaging API webhook 端點 — AI 客服版
 *
 * 路由:POST /api/webhook/line
 *
 * - GET  → LINE Console 的 webhook 驗證(回 echo 即可)
 * - POST → 收單,驗簽,解析,KB 客服判斷,自動回覆 / 升級人工
 *
 * 環境變數:
 *   LINE_CHANNEL_SECRET        ← LINE Console → Messaging API → Channel secret
 *   LINE_CHANNEL_ACCESS_TOKEN  ← LINE Console → Messaging API → Channel access token
 *
 * ⭐ 回覆策略（三層防線，見 src/lib/chat/engine.ts）
 *   1. 意圖層：廣告 → 不回；客訴/報價/訂單 → 不自動答
 *   2. 檢索層：KB 命中且分數過門檻 → 用 KB 原文回
 *   3. 紅線層：答不了 → 回客人「已轉交專人」+ 寫 handoff 進 DB
 *                → 由 secretary 的 cron 撈出後送到 Isaac 的 Telegram
 *
 * ⚠️ 為什麼不直接呼叫 Telegram？
 *   Telegram bot token 屬於 secretary profile 的憑證，
 *   不該放進 Vercel runtime。handoff 走 DB + 本機 cron，憑證面最小。
 */

import { LineChannel } from '@/lib/messaging/channels/line';
import type { InboundEvent } from '@/lib/messaging/core';
import { replyFor, type Decision } from '@/lib/chat/engine';
import {
  ensureChatTables,
  getSession,
  updateSession,
  createHandoff,
  type HandoffReason,
} from '@/lib/chat/handoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ⭐ 2026-12-27：LINE AI 客服總開關（Isaac：「LINE客服的暫時先停止後續調整完再來用」）。
 *
 * 停用時的行為（刻意設計）：
 *   - **仍然回 200** → LINE 端不會看到錯誤、不會重試轟炸 webhook
 *   - **不回覆客人** → 客人不會收到自動回覆（不會有「已轉交專人」這種半吊子回覆）
 *   - **不寫 handoff** → 不會有新的待處理問題堆在 DB
 *   - **仍記錄訊息**（chat_sessions 的對話狀態）→ 之後要恢復時有上下文可看
 *
 * ⚠️ 為什麼不用環境變數（LINE_CHAT_ENABLED）？
 *    Vercel 環境變數要進後台 UI（Isaac 手動），我改不了；
 *    而且變數預設值在這裡只能寫死。→ 用程式內常數，改一行就能開關。
 *
 * ⚠️ 恢復方式：把 ENABLE_LINE_CHAT 改成 true → commit → push main → Vercel 自動部署。
 *    記得同時把 secretary 的 cron「甘田 LINE 客服 handoff 通知」（54a7185ec15b）resume。
 *
 * ⚠️ 測試怎麼驗兩種狀態？
 *    `__test.setEnabled()` 可在測試中切換 → 同一支測試檔能驗「開」與「關」。
 *    正式環境不要呼叫它。
 */
let ENABLE_LINE_CHAT = false;

/** 單則 LINE 訊息長度上限 */
const MAX_TEXT = 5000;

function getChannel(): LineChannel {
  return new LineChannel(
    process.env.LINE_CHANNEL_SECRET ?? '',
    process.env.LINE_CHANNEL_ACCESS_TOKEN ?? '',
  );
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const echo = url.searchParams.get('echo');
  if (echo) return new Response(echo, { status: 200 });
  return new Response('ok', { status: 200 });
}

/** 從 raw webhook event 取回覆用的 replyToken */
function getReplyToken(ev: any): string | null {
  const t = ev?.replyToken;
  return typeof t === 'string' && t.length > 0 ? t : null;
}

export async function POST(request: Request) {
  const rawBody = await request.text();

  const secret = process.env.LINE_CHANNEL_SECRET ?? '';
  if (!secret) {
    console.error('[chat/line] 未設定 LINE_CHANNEL_SECRET,拒絕收單');
    // v2 = AI 客服版（KB 自動回覆 + 人工升級）
    return Response.json(
      { error: 'server not configured', v: 'chat-ai-v2' },
      { status: 503 },
    );
  }

  // ── ⭐ 2026-12-27：LINE 客服暫停開關 ──────────────────────
  //
  // 停用時：驗簽照做（確認是 LINE 來的），但**不回覆、不升級**。
  // 仍回 200 → LINE 端不重試、不告警。
  //
  // ⚠️ 為什麼不直接 503：那會讓 LINE 反覆重試同一筆訊息，
  //    反而把 webhook 打得更多。靜默接收是最乾淨的停用方式。
  if (!ENABLE_LINE_CHAT) {
    try {
      if (!getChannel().verifySignature(request.headers, rawBody)) {
        console.warn('[chat/line] 簽章驗證失敗');
        return Response.json({ error: 'invalid signature' }, { status: 401 });
      }
    } catch {
      // 驗證本身出錯 → 靜默吞掉（停用狀態不對外回應細節）
    }
    console.log('[chat/line] LINE 客服已停用（ENABLE_LINE_CHAT=false）→ 收單但未回覆');
    return Response.json({
      ok: true,
      processed: 0,
      disabled: true,
      v: 'chat-ai-v2',
    });
  }

  const ch = getChannel();

  // ── 驗簽 ────────────────────────────────────────────────
  if (!ch.verifySignature(request.headers, rawBody)) {
    console.warn('[chat/line] 簽章驗證失敗');
    return Response.json({ error: 'invalid signature' }, { status: 401 });
  }

  // ── 解析 ────────────────────────────────────────────────
  let events: InboundEvent[];
  try {
    events = ch.parseWebhook(rawBody);
  } catch (e) {
    console.error(`[chat/line] 解析失敗: ${String(e)}`);
    return Response.json({ error: 'bad payload' }, { status: 400 });
  }

  if (events.length === 0) {
    return Response.json({ ok: true, processed: 0 });
  }

  try {
    await ensureChatTables();
  } catch (e) {
    console.error(`[chat/line] 建表失敗: ${String(e)}`);
    return Response.json({ error: 'storage unavailable' }, { status: 500 });
  }

  const results: unknown[] = [];
  for (const ev of events) {
    try {
      results.push(await handleOne(ch, ev));
    } catch (e) {
      console.error(`[chat/line] 處理失敗: ${String(e)}`);
      results.push({ ok: false, error: String(e) });
    }
  }

  return Response.json({ ok: true, processed: events.length, results });
}

async function handleOne(ch: LineChannel, ev: InboundEvent) {
  const text = (ev.text || '').slice(0, MAX_TEXT);
  const senderId = ev.sender_id;

  if (!senderId) {
    return { ok: false, error: '缺少 sender_id' };
  }

  // 讀取對話狀態（連續未命中次數 + 摘要）
  const session = await getSession(ev.channel, senderId);
  const { reply, decision } = replyFor(text, {
    missCount: session.missCount,
    turns: session.turns,
  });

  // KB 命中 → 計為 hit（miss 歸零）；否則 miss+1
  const hit = decision.kind === 'answer' && decision.intent !== 'chitchat';
  const state = await updateSession(ev.channel, senderId, text, hit);

  // 決定要不要寫 handoff
  const needsHandoff =
    decision.kind === 'escalate' ||
    (decision.kind === 'handoff' && state.missCount >= 2);

  let handoffId: number | null = null;
  if (needsHandoff) {
    handoffId = await createHandoff({
      channel: ev.channel,
      senderId,
      question: text,
      reason: mapReason(decision),
      reasonText: decision.reason,
      intent: decision.intent,
      kbQuestion: decision.kbQuestion,
      kbSource: decision.kbSource,
      kbScore: decision.kbScore,
      transcript: state.turns,
    });
  }

  // ── 回覆客人 ────────────────────────────────────────────
  let replied = false;
  let replyError: string | null = null;

  if (reply) {
    const token = getReplyToken(ev.raw);
    try {
      if (token) {
        // Reply API — 免費
        await ch.reply(token, reply);
      } else {
        // 沒有 replyToken → fallback 用 push
        await ch.send({
          channel: ev.channel,
          restaurant_id: 0,
          body: reply,
          recipient_id: senderId,
          idempotency_key: `chat-${ev.channel}-${senderId}-${ev.received_at}`,
          created_at: Math.floor(ev.received_at),
          attempts: 0,
          meta: {},
        });
      }
      replied = true;
    } catch (e) {
      replyError = String(e);
      console.error(`[chat/line] 回覆失敗: ${String(e)}`);
    }
  }

  return {
    ok: true,
    sender_id: senderId,
    kind: decision.kind,
    intent: decision.intent,
    reason: decision.reason,
    kb_question: decision.kbQuestion,
    kb_score: decision.kbScore,
    replied,
    reply_error: replyError,
    handoff_id: handoffId,
    needs_human: decision.needsHuman,
  };
}

function mapReason(d: Decision): HandoffReason {
  switch (d.intent) {
    case 'complaint':
      return 'complaint';
    case 'wholesale':
      return 'wholesale';
    case 'support':
      return 'support';
    default:
      return d.needsHuman ? 'kb_miss' : 'no_contact_info';
  }
}

/** 匯出給測試用（測試用假 event，不打真 API） */
export const __test = {
  handleOne,
  getReplyToken,
  /** ⭐ 2026-12-27：測試用開關切換（正式環境不要呼叫） */
  setEnabled(v: boolean) {
    ENABLE_LINE_CHAT = v;
  },
  isEnabled() {
    return ENABLE_LINE_CHAT;
  },
};
