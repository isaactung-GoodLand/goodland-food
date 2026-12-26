/**
 * Facebook 圖文貼文（/feed）的測試
 *
 * ⭐ 2026-12-26：Isaac 要求把 #1254~#1259 的影片移除。
 *    移除後它們變成**圖文貼文**，但原本專案只有 Reel 這條路
 *    （publish-facebook.ts → /video_reels，強制需要影片）
 *    → 核准時報「Facebook 貼文需要媒體」，發布階段也會失敗。
 *
 *    → 新增 publish-facebook-feed.ts（/feed）補上這條路。
 *
 * ⚠️ 這些測試**不會真的發布** —— fetch 被 stub 掉。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FB_PHOTOS,
  publishFacebookFeed,
  truncateFbCaption,
} from '@/lib/social/publish-facebook-feed';

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

interface FetchInit {
  method?: string;
  body?: string;
}

function makeFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: FetchInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const { status = 200, json } = handler(call);
    return new Response(JSON.stringify(json), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const BASE = {
  pageId: '123456',
  pageToken: 'TOKEN_TEST_123',
};

describe('Facebook 圖文貼文（/feed）', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('純文字 → 直接 POST /feed，帶 message', async () => {
    const calls = makeFetch((c) => {
      if (c.url.includes('/feed')) {
        return { json: { id: 'FB_1', permalink_url: 'https://fb/1' } };
      }
      return { json: {} };
    });

    const r = await publishFacebookFeed({
      ...BASE,
      caption: '測試貼文',
    });

    expect(r.ok).toBe(true);
    expect(r.contentId).toBe('FB_1');
    expect(r.permalink).toBe('https://fb/1');
    expect(calls.length).toBe(1);
    expect(calls[0].url).toContain('/123456/feed');
    expect(calls[0].body.message).toBe('測試貼文');
  });

  it('帶圖 → 先建 unpublished 相片，再 attach 到 feed', async () => {
    const calls = makeFetch((c) => {
      if (c.url.includes('/photos')) return { json: { id: 'PHOTO_1' } };
      if (c.url.includes('/feed')) return { json: { id: 'FB_2' } };
      return { json: {} };
    });

    const r = await publishFacebookFeed({
      ...BASE,
      caption: '有圖的貼文',
      imageUrls: ['https://goodland-food.vercel.app/api/social/media/6'],
    });

    expect(r.ok).toBe(true);
    expect(calls.length).toBe(2);
    expect(calls[0].url).toContain('/photos');
    expect(calls[0].body.published).toBe(false);
    expect(calls[1].url).toContain('/feed');
    expect(calls[1].body.attached_media).toBeDefined();
  });

  it('超過 10 張圖 → 直接拒絕（不呼叫 API）', async () => {
    const calls = makeFetch(() => ({ json: {} }));
    const images = Array.from(
      { length: MAX_FB_PHOTOS + 1 },
      (_, i) => `https://goodland-food.vercel.app/api/social/media/${i}`
    );

    const r = await publishFacebookFeed({ ...BASE, caption: '太多圖', imageUrls: images });

    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/超過/);
    expect(calls.length).toBe(0);
  });

  it('文字超過 2200 → 截斷', () => {
    const long = '字'.repeat(2500);
    const out = truncateFbCaption(long);
    expect([...out].length).toBe(2200);
    expect(out.endsWith('…')).toBe(true);
  });

  it('Graph 錯誤 → 回傳失敗結果（不丟例外）', async () => {
    makeFetch(() => ({
      json: {
        error: {
          message: 'Invalid OAuth token',
          type: 'OAuthException',
          code: 190,
          error_subcode: 463,
        },
      },
      status: 401,
    }));

    const r = await publishFacebookFeed({ ...BASE, caption: '會失敗' });

    expect(r.ok).toBe(false);
    expect(r.error).toContain('Invalid OAuth token');
    // token 不該出現在錯誤訊息裡
    expect(r.error).not.toContain('TOKEN_TEST_123');
  });
});
