/**
 * Instagram Reel 發布模組測試
 *
 * 全部使用 mock fetch，**不會真的呼叫 Meta API**。
 * （目前環境的 token 也沒有發布權限，實測會在 create container 就失敗。）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  publishInstagramReel,
  isPublicHttpUrl,
  truncateCaption,
  IG_CAPTION_LIMIT,
  type InstagramPublishInput,
} from '@/lib/social/publish-instagram';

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

/** 建立一個假的 fetch，回應依 url / method 對應到 queue。 */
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

const baseInput: InstagramPublishInput = {
  igUserId: '17841400000000000',
  token: TOKEN,
  videoUrl: 'https://cdn.example.com/reel.mp4',
  caption: '甘田食品｜香港進口零食',
  pollIntervalMs: 0,
  maxPolls: 3,
};

describe('publishInstagramReel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('正常流程：create container → poll FINISHED → publish 成功，contentId 有值', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('/media_publish')) return { json: { id: '999888777' } };
      if (call.url.includes('/media?') || call.url.endsWith('/media')) {
        return { json: { id: 'container-abc' } };
      }
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('fields=permalink')) {
        return { json: { permalink: 'https://www.instagram.com/reel/xyz/' } };
      }
      return { json: {} };
    });

    const res = await publishInstagramReel(baseInput);

    expect(res.ok).toBe(true);
    expect(res.contentId).toBe('999888777');
    expect(res.permalink).toBe('https://www.instagram.com/reel/xyz/');
    expect(res.error).toBeNull();
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(4);
  });

  it('videoUrl 不是 http(s)（file://）→ 拒絕、不呼叫 API、retryable=false', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishInstagramReel({ ...baseInput, videoUrl: 'file:///tmp/local.mp4' });

    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(res.contentId).toBeNull();
    expect(res.error).toMatch(/公開可存取的 http\(s\)/);
    expect(calls.length).toBe(0);
  });

  it('videoUrl 是 ftp:// → 同樣拒絕且不呼叫 API', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const res = await publishInstagramReel({ ...baseInput, videoUrl: 'ftp://example.com/a.mp4' });

    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('poll 回 status_code=EXPIRED → 明確失敗', async () => {
    makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'EXPIRED' } };
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/EXPIRED/);
    expect(res.retryable).toBe(false);
  });

  it('poll 回 status_code=ERROR → 明確失敗', async () => {
    makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'ERROR' } };
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ERROR/);
    expect(res.retryable).toBe(false);
  });

  it('poll 一直 IN_PROGRESS 到上限 → 失敗、retryable=true', async () => {
    makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'IN_PROGRESS' } };
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel({ ...baseInput, maxPolls: 4 });
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.error).toMatch(/仍未就緒/);
  });

  it('create container 回 code=10 → permission 錯誤、retryable=false', async () => {
    makeFetch(() => ({
      status: 400,
      json: errorJson(10, 'Permission is not granted to access this resource'),
    }));

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/permission|code=10/);
    expect(res.retryable).toBe(false);
  });

  it('create container 回 code=190 → auth 錯誤、retryable=false', async () => {
    makeFetch(() => ({
      status: 401,
      json: errorJson(190, 'Invalid OAuth access token'),
    }));

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/auth|code=190/);
    expect(res.retryable).toBe(false);
  });

  it('caption 超過 2200 → 被截斷到上限並在 stages 記錄', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('/media_publish')) return { json: { id: '123' } };
      if (call.url.includes('fields=permalink')) return { json: {} };
      return { json: { id: 'container-abc' } };
    });

    const long = '啊'.repeat(2300);
    const res = await publishInstagramReel({ ...baseInput, caption: long });

    expect(res.ok).toBe(true);
    const createCall = calls.find((c) => c.url.includes('/media?') && c.method === 'POST')!;
    expect(Array.from(createCall.body.caption as string).length).toBe(IG_CAPTION_LIMIT);
    const validateStage = res.stages.find((s) => s.step === 'validate')!;
    expect(validateStage.detail).toMatch(/截斷/);
  });

  it('coverUrl 有值 → create container body 帶 cover_url', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('/media_publish')) return { json: { id: '123' } };
      if (call.url.includes('fields=permalink')) return { json: {} };
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel({
      ...baseInput,
      coverUrl: 'https://cdn.example.com/cover.jpg',
      thumbOffset: 1500,
      shareToFeed: true,
      isAiGenerated: false,
    });

    expect(res.ok).toBe(true);
    const createCall = calls.find((c) => c.url.includes('/media?') && c.method === 'POST')!;
    expect(createCall.body.cover_url).toBe('https://cdn.example.com/cover.jpg');
    expect(createCall.body.thumb_offset).toBe(1500);
    expect(createCall.body.share_to_feed).toBe(true);
    expect(createCall.body.media_type).toBe('REELS');
    expect(createCall.body.video_url).toBe(baseInput.videoUrl);
  });

  it('token 出現在錯誤訊息 → 被 scrub 掉', async () => {
    makeFetch(() => ({
      status: 400,
      json: errorJson(190, `Invalid token ${TOKEN} supplied`),
    }));

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(TOKEN);
    expect(res.error).toContain('[REDACTED]');
  });

  it('poll 在用完次數前就 FINISHED → 立刻停止，不再多輪詢', async () => {
    const calls = makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('/media_publish')) return { json: { id: '123' } };
      if (call.url.includes('fields=permalink')) return { json: {} };
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel({ ...baseInput, maxPolls: 5 });
    expect(res.ok).toBe(true);
    const polls = calls.filter((c) => c.url.includes('fields=status_code'));
    expect(polls.length).toBe(1);
  });

  it('publish 回 code=4（限流）→ retryable=true', async () => {
    makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('/media_publish')) {
        return { status: 429, json: errorJson(4, 'Application request limit reached') };
      }
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.error).toMatch(/rate_limit|code=4/);
  });

  it('permalink 取用失敗 → 仍算成功（ok=true）', async () => {
    makeFetch((call) => {
      if (call.url.includes('fields=status_code')) return { json: { status_code: 'FINISHED' } };
      if (call.url.includes('/media_publish')) return { json: { id: '123' } };
      if (call.url.includes('fields=permalink')) {
        return { status: 400, json: errorJson(100, 'bad field') };
      }
      return { json: { id: 'container-abc' } };
    });

    const res = await publishInstagramReel(baseInput);
    expect(res.ok).toBe(true);
    expect(res.contentId).toBe('123');
    expect(res.permalink).toBeNull();
    const permStage = res.stages.find((s) => s.step === 'permalink')!;
    expect(permStage.ok).toBe(false);
  });
});

describe('isPublicHttpUrl / truncateCaption', () => {
  it('只接受 http/https', () => {
    expect(isPublicHttpUrl('https://a.com/x.mp4')).toBe(true);
    expect(isPublicHttpUrl('http://a.com/x.mp4')).toBe(true);
    expect(isPublicHttpUrl('file:///tmp/x.mp4')).toBe(false);
    expect(isPublicHttpUrl('ftp://a.com/x.mp4')).toBe(false);
    expect(isPublicHttpUrl('')).toBe(false);
    expect(isPublicHttpUrl('不是網址')).toBe(false);
  });

  it('caption 截斷以字元計', () => {
    expect(truncateCaption('短').truncated).toBe(false);
    const r = truncateCaption('a'.repeat(3000));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(IG_CAPTION_LIMIT);
  });
});
