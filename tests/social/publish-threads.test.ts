/**
 * Threads 發布模組測試
 *
 * 全部使用 mock fetch，**不會真的呼叫 Meta API**。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  publishThreadsPost,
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
    // create + publish 兩段
    expect(calls.length).toBe(2);
    const createCall = calls[0];
    expect(createCall.url).toContain('https://graph.threads.com/v1.0/778899001122/threads');
    expect(createCall.body.media_type).toBe('TEXT');
    expect(createCall.body.text).toBe(baseInput.text);
    const publishCall = calls[1];
    expect(publishCall.url).toContain('/threads_publish');
    expect(publishCall.body.creation_id).toBe('container-1');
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
    // 上限以 UTF-8 bytes 計 → 500 個中文字 = 1500 bytes，只能留 166 個字
    expect(Buffer.byteLength(calls[0].body.text as string, 'utf8')).toBeLessThanOrEqual(
      THREADS_TEXT_LIMIT
    );
    expect(Array.from(calls[0].body.text as string).length).toBeLessThan(600);
    const validateStage = res.stages.find((s) => s.step === 'validate')!;
    expect(validateStage.detail).toMatch(/截斷/);
  });

  it('text 超過 500 bytes（emoji）→ 依 bytes 判定（字元數 < 500 但 bytes 超過）', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/threads_publish')) return { json: { id: '1' } };
      return { json: { id: 'container-5' } };
    });

    // 每個 emoji 4 bytes → 130 個 = 520 bytes > 500，但字元數只有 130
    const emoji = '🍎'.repeat(130);
    expect(Buffer.byteLength(emoji, 'utf8')).toBeGreaterThan(THREADS_TEXT_LIMIT);
    expect(Array.from(emoji).length).toBeLessThan(THREADS_TEXT_LIMIT);

    const res = await publishThreadsPost({ ...baseInput, text: emoji });

    expect(res.ok).toBe(true);
    expect(Buffer.byteLength(calls[0].body.text as string, 'utf8')).toBeLessThanOrEqual(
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

describe('isPublicHttpsUrl / truncateThreadsText', () => {
  it('isPublicHttpsUrl 只接受 https', () => {
    expect(isPublicHttpsUrl('https://a.com/x.mp4')).toBe(true);
    expect(isPublicHttpsUrl('http://a.com/x.mp4')).toBe(false);
    expect(isPublicHttpsUrl('file:///tmp/x.mp4')).toBe(false);
    expect(isPublicHttpsUrl('')).toBe(false);
  });

  it('以 UTF-8 bytes 判定長度', () => {
    expect(truncateThreadsText('短').truncated).toBe(false);
    const r = truncateThreadsText('🍎'.repeat(130));
    expect(r.truncated).toBe(true);
    expect(Buffer.byteLength(r.text, 'utf8')).toBeLessThanOrEqual(THREADS_TEXT_LIMIT);
  });
});
