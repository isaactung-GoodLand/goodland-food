/**
 * Threads 發布模組測試
 *
 * 全部使用 mock fetch，**不會真的呼叫 Meta API**。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  publishThreadsPost,
  deleteThreadsPost,
  isPublicHttpsUrl,
  truncateThreadsText,
  THREADS_TEXT_LIMIT,
  type ThreadsPublishInput,
} from '@/lib/social/publish-threads';

const TOKEN = 'SECRETTOKENVALUE1234567890';

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

/** fetch 的 init 形狀（只需用到 method / body） */
interface FetchInit {
  method?: string;
  body?: string;
}

function makeFetch(handler: (call: Call, i: number) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: FetchInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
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

function errorJson(code: number, message: string, subcode?: number) {
  return {
    error: {
      message,
      type: 'OAuthException',
      code,
      ...(subcode != null ? { error_subcode: subcode } : {}),
    },
  };
}

const baseInput: ThreadsPublishInput = {
  threadsUserId: '778899001122',
  token: TOKEN,
  mediaType: 'TEXT',
  text: '甘田食品｜香港進口零食 ☕',
  waitBeforePublishMs: 0,
};

describe('publishThreadsPost', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('TEXT 正常成功', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: 'thread-999' } };
      return { json: { id: 'container-1' } };
    });

    const res = await publishThreadsPost(baseInput);

    expect(res.ok).toBe(true);
    expect(res.contentId).toBe('thread-999');
    expect(res.error).toBeNull();
    expect(res.retryable).toBe(false);
    // create + (狀態輪詢) + publish
    const createCall = calls.find((c) => c.url.includes('/778899001122/threads'));
    expect(createCall).toBeDefined();
    expect(createCall!.url).toContain(
      'https://graph.threads.com/v1.0/778899001122/threads'
    );
    expect(createCall!.body.media_type).toBe('TEXT');
    expect(createCall!.body.text).toBe(baseInput.text);
    const publishCall = calls.find((c) => c.url.includes('/threads_publish'));
    expect(publishCall).toBeDefined();
    expect(publishCall!.url).toContain('/threads_publish');
    expect(publishCall!.body.creation_id).toBe('container-1');
    // 輪詢必須發生在 publish 之前
    const statusIdx = calls.findIndex((c) => c.url.includes('fields=status'));
    const publishIdx = calls.findIndex((c) => c.url.includes('/threads_publish'));
    expect(statusIdx).toBeGreaterThan(-1);
    expect(publishIdx).toBeGreaterThan(statusIdx);
  });

  it('VIDEO 正常成功（帶 video_url）', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: 'thread-888' } };
      return { json: { id: 'container-2' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      mediaType: 'VIDEO',
      videoUrl: 'https://cdn.example.com/clip.mp4',
      text: '影片貼文',
    });

    expect(res.ok).toBe(true);
    expect(res.contentId).toBe('thread-888');
    expect(calls[0].body.media_type).toBe('VIDEO');
    expect(calls[0].body.video_url).toBe('https://cdn.example.com/clip.mp4');
    expect(calls[0].body.image_url).toBeUndefined();
  });

  it('mediaType 非法值 → 明確錯誤、不呼叫 API', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishThreadsPost({
      ...baseInput,
      mediaType: 'REEL' as unknown as ThreadsPublishInput['mediaType'],
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/media_type 非法/);
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('VIDEO 但缺 videoUrl → 明確錯誤、不呼叫 API', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishThreadsPost({ ...baseInput, mediaType: 'VIDEO' });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/videoUrl 為必填/);
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('IMAGE 但缺 imageUrl → 明確錯誤、不呼叫 API', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishThreadsPost({ ...baseInput, mediaType: 'IMAGE' });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/imageUrl 為必填/);
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('IMAGE 正常成功（帶 image_url）', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: 'thread-777' } };
      return { json: { id: 'container-3' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      mediaType: 'IMAGE',
      imageUrl: 'https://cdn.example.com/pic.jpg',
    });

    expect(res.ok).toBe(true);
    expect(calls[0].body.media_type).toBe('IMAGE');
    expect(calls[0].body.image_url).toBe('https://cdn.example.com/pic.jpg');
  });

  it('TEXT 超過 500 字元 → 截斷', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: '1' } };
      return { json: { id: 'container-4' } };
    });

    const res = await publishThreadsPost({ ...baseInput, text: '字'.repeat(600) });

    expect(res.ok).toBe(true);
    // ⭐ 2026-12-26 實測確認：上限是 500 個 **code points**（不是 bytes）。
    //    中文 500 字（1500 bytes）→ Threads 接受；501 字 → 拒絕。
    //    → 截斷後應該剛好 500 字元。
    expect(Array.from(calls[0].body.text as string).length).toBe(
      THREADS_TEXT_LIMIT
    );
    const validateStage = res.stages.find((s) => s.step === 'validate')!;
    expect(validateStage.detail).toMatch(/截斷/);
  });

  it('text 超過 500 字元（emoji）→ 依 code points 判定', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: '1' } };
      return { json: { id: 'container-5' } };
    });

    // ⭐ 2026-12-26 實測：🍎 = 1 個 code point（4 bytes）。
    //    官方上限是 500 **characters**（code points），
    //    → 130 個 emoji（130 cp / 520 bytes）**不會**超限，不該被截斷。
    const emoji = '🍎'.repeat(130);
    expect(Buffer.byteLength(emoji, 'utf8')).toBeGreaterThan(THREADS_TEXT_LIMIT);
    expect(Array.from(emoji).length).toBeLessThan(THREADS_TEXT_LIMIT);

    const res = await publishThreadsPost({ ...baseInput, text: emoji });

    expect(res.ok).toBe(true);
    // 沒超限 → 不截斷，文字原封不動
    expect(calls[0].body.text as string).toBe(emoji);
    expect(res.stages.find((s) => s.step === 'validate')!.detail).not.toMatch(/截斷/);
  });

  it('text 超過 500 字元（emoji 501 個）→ 截斷到 500', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: '1' } };
      return { json: { id: 'container-5b' } };
    });

    const emoji = '🍎'.repeat(501);
    const res = await publishThreadsPost({ ...baseInput, text: emoji });

    expect(res.ok).toBe(true);
    expect(Array.from(calls[0].body.text as string).length).toBe(
      THREADS_TEXT_LIMIT
    );
    expect(res.stages.find((s) => s.step === 'validate')!.detail).toMatch(/截斷/);
  });

  it('videoUrl 是 http:// (非 https) → 拒絕、不呼叫 API', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishThreadsPost({
      ...baseInput,
      mediaType: 'VIDEO',
      videoUrl: 'http://cdn.example.com/clip.mp4',
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/公開可存取的 https URL/);
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('create 回 code=10 → permission、retryable=false', async () => {
    makeFetch(() => ({
      status: 400,
      json: errorJson(10, 'Permission is not granted to access this resource'),
    }));

    const res = await publishThreadsPost(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/permission|code=10/);
    expect(res.retryable).toBe(false);
  });

  it('create 回 code=190 → auth、retryable=false', async () => {
    makeFetch(() => ({ status: 401, json: errorJson(190, 'Invalid OAuth access token') }));

    const res = await publishThreadsPost(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/auth|code=190/);
    expect(res.retryable).toBe(false);
  });

  it('publish 回 code=4 → retryable=true', async () => {
    makeFetch((call) => {
      if (call.url.includes('/threads_publish')) {
        return { status: 429, json: errorJson(4, 'Application request limit reached') };
      }
      return { json: { id: 'container-6' } };
    });

    const res = await publishThreadsPost(baseInput);
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.error).toMatch(/rate_limit|code=4/);
  });

  it('token 出現在錯誤訊息 → 被 scrub 掉', async () => {
    makeFetch(() => ({
      status: 400,
      json: errorJson(190, `Invalid token ${TOKEN} supplied`),
    }));

    const res = await publishThreadsPost(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(TOKEN);
    expect(res.error).toContain('[REDACTED]');
  });
});

describe('deleteThreadsPost', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('成功刪除 → 回 ok=true', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true }),
    });

    const res = await deleteThreadsPost({
      threadsUserId: 'THREADS_1',
      token: TOKEN,
      contentId: 'MEDIA_1',
    });
    expect(res.ok).toBe(true);
    expect(res.error).toBeNull();
  });

  it('缺少 contentId → 明確錯誤、不呼叫 API', async () => {
    const res = await deleteThreadsPost({
      threadsUserId: 'THREADS_1',
      token: TOKEN,
      contentId: '',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('contentId');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('平台不支援刪除端點 → 回錯誤訊息並提示手動刪除', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: { message: 'Not Found', code: 404 } }),
    });

    const res = await deleteThreadsPost({
      threadsUserId: 'THREADS_1',
      token: TOKEN,
      contentId: 'MEDIA_1',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('手動刪除');
  });

  it('token 出現在錯誤訊息 → 被 scrub 掉', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ error: { message: `Invalid token ${TOKEN}`, code: 190 } }),
    });

    const res = await deleteThreadsPost({
      threadsUserId: 'THREADS_1',
      token: TOKEN,
      contentId: 'MEDIA_1',
    });
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(TOKEN);
  });

  it('reply_to_id 有帶 → 進到 container body', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: 'container-1' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: 'thread-777' }),
      });

    await publishThreadsPost({
      threadsUserId: '778899001122',
      token: TOKEN,
      mediaType: 'TEXT',
      text: '回覆串',
      replyToId: 'PARENT_POST_123',
      replyControl: 'accounts_you_follow',
      waitBeforePublishMs: 0,
    });

    const body = (fetch as any).mock.calls[0][1].body;
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    expect(parsed.reply_to_id).toBe('PARENT_POST_123');
    expect(parsed.reply_control).toBe('accounts_you_follow');
  });

  it('端點是 DELETE /{media-id}（不放 threads user id）', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true }),
    });

    await deleteThreadsPost({
      threadsUserId: 'THREADS_1',
      token: TOKEN,
      contentId: 'MEDIA_1',
    });

    const calledUrl = (fetch as any).mock.calls[0][0] as string;
    expect(calledUrl).toContain('/MEDIA_1');
    // 官方端點：DELETE https://graph.threads.com/v1.0/{threads-media-id}
    expect(calledUrl).not.toContain('THREADS_1');
  });
});

/**
 * ⭐ 2026-12-25：容器狀態輪詢（官方文件沒寫，但實務必需）
 *
 * 背景：媒體由 Meta 端非同步抓取處理，處理時間不固定。
 * 官方文件只說「等約 30 秒」，但固定等待後容器可能還沒好 →
 * publish 會回 "The requested resource does not exist"（錯誤訊息看不出原因）。
 *
 * 正確做法：輪詢 GET /{creation_id}?fields=status,error_message 直到 FINISHED。
 */
describe('publishThreadsPost 容器狀態輪詢', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('容器 IN_PROGRESS 時不 publish，等到 FINISHED 才發布', async () => {
    let statusCallCount = 0;
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: 'thread-ready' } };
      if (call.url.includes('fields=status')) {
        // 第 1 次輪詢 IN_PROGRESS，第 2 次 FINISHED
        statusCallCount += 1;
        return {
          json: {
            status: statusCallCount >= 2 ? 'FINISHED' : 'IN_PROGRESS',
          },
        };
      }
      return { json: { id: 'container-poll' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      containerPollIntervalMs: 1,
      containerReadyTimeoutMs: 5000,
    });

    expect(res.ok).toBe(true);
    // 必須有輪詢過，且 publish 發生在輪詢之後
    const statusCalls = calls.filter((c) => c.url.includes('fields=status'));
    const publishIdx = calls.findIndex((c) => c.url.includes('/threads_publish'));
    expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    expect(publishIdx).toBeGreaterThan(statusCalls.length - 1);
  });

  it('容器 status=ERROR 時中止，不發布', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('fields=status')) {
        return { json: { status: 'ERROR', error_message: '媒體下載失敗' } };
      }
      return { json: { id: 'container-err' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      containerPollIntervalMs: 1,
      containerReadyTimeoutMs: 5000,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('媒體下載失敗');
    expect(calls.some((c) => c.url.includes('/threads_publish'))).toBe(false);
  });

  it('容器 status=EXPIRED 時中止', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('fields=status')) return { json: { status: 'EXPIRED' } };
      return { json: { id: 'container-exp' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      containerPollIntervalMs: 1,
      containerReadyTimeoutMs: 5000,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('過期');
    expect(calls.some((c) => c.url.includes('/threads_publish'))).toBe(false);
  });

  it('查不到 status 欄位時相容處理：直接發布（不卡住）', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: 'thread-compat' } };
      if (call.url.includes('fields=status')) return { json: { id: 'no-status-here' } };
      return { json: { id: 'container-compat' } };
    });

    const res = await publishThreadsPost({
      ...baseInput,
      containerPollIntervalMs: 1,
      containerReadyTimeoutMs: 5000,
    });

    expect(res.ok).toBe(true);
    expect(calls.some((c) => c.url.includes('/threads_publish'))).toBe(true);
  });
});

describe('isPublicHttpsUrl / truncateThreadsText', () => {
  it('isPublicHttpsUrl 只接受 https', () => {
    expect(isPublicHttpsUrl('https://a.com/x.mp4')).toBe(true);
    expect(isPublicHttpsUrl('http://a.com/x.mp4')).toBe(false);
    expect(isPublicHttpsUrl('file:///tmp/x.mp4')).toBe(false);
    expect(isPublicHttpsUrl('')).toBe(false);
  });

  it('以 code points 判定長度（2026-12-26 實測確認）', () => {
    expect(truncateThreadsText('短').truncated).toBe(false);

    // 中文 500 字（1500 bytes）→ 不截斷（實測 Threads 接受）
    const cn = truncateThreadsText('字'.repeat(500));
    expect(cn.truncated).toBe(false);
    expect(Array.from(cn.text).length).toBe(500);

    // 中文 501 字 → 截斷到剛好 500
    const cn2 = truncateThreadsText('字'.repeat(501));
    expect(cn2.truncated).toBe(true);
    expect(Array.from(cn2.text).length).toBe(THREADS_TEXT_LIMIT);

    // 🍎 = 1 個 code point（4 bytes）→ 130 個不超限（舊的 bytes 規則會誤判）
    const emoji = truncateThreadsText('🍎'.repeat(130));
    expect(emoji.truncated).toBe(false);
    expect(Array.from(emoji.text).length).toBe(130);

    // 501 個 → 截斷
    const emoji2 = truncateThreadsText('🍎'.repeat(501));
    expect(emoji2.truncated).toBe(true);
    expect(Array.from(emoji2.text).length).toBe(THREADS_TEXT_LIMIT);
  });
});
