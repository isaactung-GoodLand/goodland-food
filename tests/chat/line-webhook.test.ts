/**
 * LINE webhook 端到端測試
 *
 * 測的是「真的走過 route handler + 真的寫 Neon」，
 * 只有 LINE API 呼叫被 stub（避免打真 API）。
 *
 * 覆蓋：
 *   - 可回答 → 回客人 + 不產 handoff
 *   - 不能回答 → 回客人「轉交專人」+ 產生 handoff
 *   - 廣告 → 不回 + 不產 handoff
 *   - 冪等/狀態：連續兩輪未命中 → handoff
 *   - handoff 寫入後能被通知腳本撈到
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { POST, __test } from '@/app/api/webhook/line/route';
import {
  ensureChatTables,
  listPendingHandoffs,
  markNotified,
} from '@/lib/chat/handoff';
import { pool } from '@/lib/db';

// 測試用 channel secret
const TEST_SECRET = 'test-channel-secret-for-line-webhook-e2e';

/** 攔截 fetch，擋掉真的打 LINE API */
const realFetch = globalThis.fetch;
let sentReplies: Array<{ token: string; text: string }> = [];

beforeAll(async () => {
  process.env.LINE_CHANNEL_SECRET = TEST_SECRET;
  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-access-token';
  // ⭐ 2026-12-27：LINE 客服預設是「停用」→ 測試要明確打開才測得動
  __test.setEnabled(true);
  await ensureChatTables();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await pool.end();
});

function sign(body: string): string {
  return crypto.createHmac('sha256', TEST_SECRET).update(body, 'utf8').digest('base64');
}

function makeEvent(text: string, userId: string) {
  return {
    type: 'message',
    replyToken: `rt-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    source: { type: 'user', userId },
    message: { type: 'text', text },
  };
}

async function post(text: string, userId: string) {
  const body = JSON.stringify({ destination: 'Utest', events: [makeEvent(text, userId)] });
  const req = new Request('https://example.test/api/webhook/line', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-line-signature': sign(body),
    },
    body,
  });

  sentReplies = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.includes('api.line.me')) {
      if (init?.body) {
        try {
          const p = JSON.parse(String(init.body));
          sentReplies.push({ token: p.replyToken, text: p.messages?.[0]?.text ?? '' });
        } catch {
          /* ignore */
        }
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(input, init);
  }) as any;

  const res = await POST(req);
  const json = await res.json();
  return { res, json };
}

describe('LINE webhook 端到端', () => {
  it('未設定憑證時 → 503', async () => {
    const saved = process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_SECRET;
    const req = new Request('https://example.test/api/webhook/line', {
      method: 'POST',
      body: '{}',
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    process.env.LINE_CHANNEL_SECRET = saved;
  });

  /**
   * ⭐ 2026-12-27：LINE 客服暫停狀態的行為
   *
   * Isaac：「LINE客服的暫時先停止後續調整完再來用」
   *
   * 停用時必須：
   *   - 回 200（LINE 端不重試、不告警）
   *   - 不回覆客人
   *   - 不產 handoff（不堆待處理問題）
   *   - 簽章錯誤仍要 401（不能變成無門檻的公開端點）
   */
  describe('停用開關（ENABLE_LINE_CHAT=false）', () => {
    afterEach(() => {
      __test.setEnabled(true); // 還原給其他測試
    });

    it('原始碼的預設常數是停用（正式環境不會被測試改掉）', async () => {
      // ⭐ 用「讀原始碼」驗，而不是讀執行中的變數
      //    （beforeAll 已把執行中的值設成 true）
      const { readFileSync } = await import('node:fs');
      const src = readFileSync(
        new URL('../../src/app/api/webhook/line/route.ts', import.meta.url),
        'utf8'
      );
      expect(src).toMatch(/let ENABLE_LINE_CHAT = false;/);
    });

    it('停用時 → 回 200、不回覆、不產 handoff', async () => {
      __test.setEnabled(false);
      const uid = `u-disabled-${Date.now()}`;
      const { res, json } = await post('煮茶機要煮多久', uid);

      expect(res.status).toBe(200);
      expect(json.disabled).toBe(true);
      expect(json.processed).toBe(0);
      // 不回覆客人
      expect(sentReplies.length).toBe(0);
      // 不產 handoff
      const pending = await listPendingHandoffs(100);
      expect(pending.find((h) => h.sender_id === uid)).toBeUndefined();
    });

    it('停用時簽章錯誤仍要 401（不能變成公開端點）', async () => {
      __test.setEnabled(false);
      const req = new Request('https://example.test/api/webhook/line', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-line-signature': 'bogus' },
        body: JSON.stringify({ events: [] }),
      });
      const res = await POST(req);
      expect(res.status).toBe(401);
    });
  });

  it('簽章錯誤 → 401', async () => {
    const req = new Request('https://example.test/api/webhook/line', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-line-signature': 'bogus' },
      body: JSON.stringify({ events: [] }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('可回答的問題 → 回覆客人、不產 handoff', async () => {
    const uid = `u-answer-${Date.now()}`;
    const { json } = await post('煮茶機要煮多久', uid);
    const r = json.results[0];
    expect(r.kind).toBe('answer');
    expect(r.replied).toBe(true);
    expect(r.handoff_id).toBeNull();
    expect(r.needs_human).toBe(false);
    expect(sentReplies[0].text).toContain('8 分鐘');
  });

  it('不能回答的問題（報價）→ 轉人工 + 產 handoff', async () => {
    const uid = `u-price-${Date.now()}`;
    const { json } = await post('100g 多少錢', uid);
    const r = json.results[0];
    expect(r.kind).toBe('escalate');
    expect(r.needs_human).toBe(true);
    expect(r.handoff_id).toBeTruthy();
    expect(r.replied).toBe(true);
    expect(sentReplies[0].text).toContain('專人');
  });

  it('廣告 → 不回、不產 handoff', async () => {
    const uid = `u-spam-${Date.now()}`;
    const { json } = await post('免費領獎品加賴', uid);
    const r = json.results[0];
    expect(r.kind).toBe('ignore');
    expect(r.replied).toBe(false);
    expect(r.handoff_id).toBeNull();
    expect(sentReplies.length).toBe(0);
  });

  it('連續兩輪未命中 → 第二次才轉人工', async () => {
    const uid = `u-miss-${Date.now()}`;
    const first = await post('你們會不會吃小孩', uid);
    expect(first.json.results[0].kind).toBe('handoff');
    expect(first.json.results[0].handoff_id).toBeNull();

    const second = await post('你們會不會吃小孩', uid);
    expect(second.json.results[0].kind).toBe('escalate');
    expect(second.json.results[0].handoff_id).toBeTruthy();
  });

  it('handoff 會被通知腳本撈到（且標記後不再出現）', async () => {
    const uid = `u-notify-${Date.now()}`;
    await post('我要做經銷代理', uid);

    const pending = await listPendingHandoffs(50);
    const mine = pending.find((h) => h.sender_id === uid);
    expect(mine).toBeTruthy();
    expect(mine!.reason).toBe('wholesale');
    expect(mine!.question).toBe('我要做經銷代理');

    // 標記已通知（UPDATE，不 DELETE）
    await markNotified([mine!.id]);
    const after = await listPendingHandoffs(50);
    expect(after.find((h) => h.id === mine!.id)).toBeUndefined();
  });

  it('回答後 miss_count 歸零（不會累積誤觸發）', async () => {
    const uid = `u-reset-${Date.now()}`;
    await post('你們會不會吃小孩', uid);   // miss 1
    await post('煮茶機要煮多久', uid);       // hit → 歸零
    const third = await post('你們會不會吃小孩', uid);  // 應該還是 miss 1
    expect(third.json.results[0].kind).toBe('handoff');
  });
});
