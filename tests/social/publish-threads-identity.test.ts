/**
 * Threads 發布「身份確認」防線的測試
 *
 * ⚠️ 2026-12-27 實測事故：
 *   #3969 / #3970（Threads 回覆鏈）發布後，驗證階段拿到的貼文內容是
 *   **別的 job 的文案**（#3032 的「絲襪奶茶沒有絲襪?」+ 4 張圖輪播），
 *   回覆鏈自己的純文字內容完全沒出現。
 *   → publisher 回傳的 media id 指向了別的貼文。
 *
 * 修法：發布後把 media id 讀回來，確認 text 開頭是我們這次送出的內容。
 *       不符 → 當成**不可重試**的錯誤（重發只會多一則不對的貼文）。
 *
 * 這些測試全部用 mock fetch，**不會真的呼叫 Meta API**。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { publishThreadsPost } from '@/lib/social/publish-threads';

const TOKEN = 'SECRETTOKENVALUE1234567890';
const USER_ID = '42179650708300994';

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function makeFetch(
  handler: (call: Call, i: number) => { status?: number; json: unknown }
) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body
        ? (JSON.parse(init.body as string) as Record<string, unknown>)
        : {},
    };
    calls.push(call);
    const { status = 200, json } = handler(call, calls.length - 1);
    return new Response(JSON.stringify(json), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

/**
 * 標準的「發布成功」流程回應序列：
 *   1. 建立容器 → { id: 'container-1' }
 *   2. 輪詢狀態 → { status: 'FINISHED' }
 *   3. 發布 → { id: 'media-1' }
 *   4. 讀回貼文 → { text: <實際貼出去的文字> }
 */
function publishFlow(actualText: string) {
  return makeFetch((call, i) => {
    const url = call.url;
    if (url.includes('/threads_publish')) {
      return { json: { id: 'media-1' } };
    }
    if (url.includes('fields=text')) {
      return { json: { text: actualText } };
    }
    if (url.includes('fields=status')) {
      return { json: { status: 'FINISHED' } };
    }
    // 建立容器
    return { json: { id: `container-${i}` } };
  });
}

const EXPECTED_TEXT = '如果重來一次，你會先改哪一步？';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Threads 發布後身份確認（2026-12-27 防線）', () => {
  it('內容一致 → 發布成功，回傳 media-1', async () => {
    const calls = publishFlow(EXPECTED_TEXT);
    const r = await publishThreadsPost({
      threadsUserId: USER_ID,
      token: TOKEN,
      mediaType: 'TEXT',
      text: EXPECTED_TEXT,
    });

    expect(r.ok).toBe(true);
    expect(r.contentId).toBe('media-1');
    // 確實有發出讀回貼文的請求
    expect(calls.some((c) => c.url.includes('fields=text'))).toBe(true);
  });

  it('內容不符（拿到別的 job 的貼文）→ 失敗且不可重試', async () => {
    publishFlow('絲襪奶茶沒有絲襪? 名字從一個動作來');
    const r = await publishThreadsPost({
      threadsUserId: USER_ID,
      token: TOKEN,
      mediaType: 'TEXT',
      text: EXPECTED_TEXT,
    });

    expect(r.ok).toBe(false);
    expect(r.retryable).toBe(false); // 關鍵：不可重試，避免重發轟炸帳號
    expect(String(r.error)).toContain('發布結果不符預期');
  });

  it('發布後讀回貼文失敗 → 不阻擋發布（確認步驟本身不該害到成功）', async () => {
    makeFetch((call) => {
      const url = call.url;
      if (url.includes('/threads_publish')) {
        return { json: { id: 'media-1' } };
      }
      if (url.includes('fields=text')) {
        return { status: 500, json: { error: { message: '暫時故障', code: 2 } } };
      }
      if (url.includes('fields=status')) {
        return { json: { status: 'FINISHED' } };
      }
      return { json: { id: 'container-1' } };
    });

    const r = await publishThreadsPost({
      threadsUserId: USER_ID,
      token: TOKEN,
      mediaType: 'TEXT',
      text: EXPECTED_TEXT,
    });

    expect(r.ok).toBe(true);
    expect(r.contentId).toBe('media-1');
  });

  it('沒有 text（純媒體貼文）→ 不做確認步驟', async () => {
    const calls = publishFlow('whatever');
    const r = await publishThreadsPost({
      threadsUserId: USER_ID,
      token: TOKEN,
      mediaType: 'IMAGE',
      imageUrl: 'https://goodland-food.vercel.app/threads/x.jpg',
    });

    expect(r.ok).toBe(true);
    expect(calls.some((c) => c.url.includes('fields=text'))).toBe(false);
  });
});
