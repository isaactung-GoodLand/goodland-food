/**
 * Instagram 圖文貼文（單張 / 輪播）的測試
 *
 * ⭐ 2026-12-26 新增。原專案只有 publish-instagram.ts（只支援 Reel），
 *    但甘田的 IG 內容是產品圖文 → 補 publish-instagram-feed.ts。
 *
 * ⚠️ 這些測試**不會真的發布** —— fetch 被 stub 掉。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IG_CAROUSEL_MAX,
  IG_CAROUSEL_MIN,
  isPublicHttpUrl,
  publishInstagramFeed,
  shouldUseCarousel,
  truncateCaption,
} from '@/lib/social/publish-instagram-feed';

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
  igUserId: 'IG_12345',
  token: 'TOKEN_TEST_123',
};

const IMG = 'https://goodland-food.vercel.app/products/iopenmall/P1102402457961_1.jpg';

describe('Instagram 圖文貼文（單張 / 輪播）', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('參數驗證', () => {
    it('沒有圖片 → 擋下（不呼叫 API）', async () => {
      const calls = makeFetch(() => ({ json: {} }));
      const r = await publishInstagramFeed({ ...BASE, imageUrls: [] });
      expect(r.ok).toBe(false);
      expect(r.retryable).toBe(false);
      expect(r.error).toContain('缺少圖片網址');
      expect(calls.length).toBe(0);
    });

    it('非 http(s) 網址 → 擋下（不可重試）', async () => {
      const calls = makeFetch(() => ({ json: {} }));
      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: ['file:///tmp/a.jpg'],
      });
      expect(r.ok).toBe(false);
      expect(r.retryable).toBe(false);
      expect(r.error).toContain('公開可存取的 http(s) URL');
      expect(calls.length).toBe(0);
    });

    it('超過 20 張 → 擋下', async () => {
      const calls = makeFetch(() => ({ json: {} }));
      const urls = Array.from({ length: IG_CAROUSEL_MAX + 1 }, (_, i) => `${IMG}?i=${i}`);
      const r = await publishInstagramFeed({ ...BASE, imageUrls: urls });
      expect(r.ok).toBe(false);
      expect(r.error).toContain('超過 IG 輪播上限');
      expect(calls.length).toBe(0);
    });

    it('isPublicHttpUrl 判斷正確', () => {
      expect(isPublicHttpUrl('https://a.com/b.jpg')).toBe(true);
      expect(isPublicHttpUrl('http://a.com/b.jpg')).toBe(true);
      expect(isPublicHttpUrl('file:///tmp/a.jpg')).toBe(false);
      expect(isPublicHttpUrl('/local/a.jpg')).toBe(false);
      expect(isPublicHttpUrl('')).toBe(false);
    });

    it('shouldUseCarousel：≥2 張走輪播，1 張走單張', () => {
      expect(shouldUseCarousel(['a', 'b'])).toBe(true);
      expect(shouldUseCarousel(['a'])).toBe(false);
      expect(shouldUseCarousel(['a'], true)).toBe(true);
      expect(IG_CAROUSEL_MIN).toBe(2);
    });
  });

  describe('caption 截斷', () => {
    it('不超過 2200 → 原樣', () => {
      const r = truncateCaption('a'.repeat(100));
      expect(r.truncated).toBe(false);
      expect(r.text.length).toBe(100);
    });

    it('超過 2200 → 截斷到 2200', () => {
      const r = truncateCaption('a'.repeat(3000));
      expect(r.truncated).toBe(true);
      expect(Array.from(r.text).length).toBe(2200);
    });
  });

  describe('單張圖片', () => {
    it('建立容器 → 發布 → 取 permalink', async () => {
      const calls = makeFetch((call) => {
        if (call.url.includes('/media_publish')) return { json: { id: 'IG_MEDIA_1' } };
        if (call.url.includes('/media')) return { json: { id: 'CONTAINER_1' } };
        return { json: { permalink: 'https://www.instagram.com/p/ABC/' } };
      });

      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [IMG],
        caption: '三點三拼配茶｜營業用真的比較省',
        pollIntervalMs: 0,
      });

      expect(r.ok).toBe(true);
      expect(r.contentId).toBe('IG_MEDIA_1');
      expect(r.permalink).toBe('https://www.instagram.com/p/ABC/');

      // 容器建立
      const create = calls.find((c) => c.url.includes('/media') && !c.url.includes('media_publish'));
      expect(create?.body.image_url).toBe(IMG);
      expect(create?.body.caption).toContain('營業用');
      // 單張不該帶 media_type
      expect(create?.body.media_type).toBeUndefined();
      // 發布
      const pub = calls.find((c) => c.url.includes('/media_publish'));
      expect(pub?.body.creation_id).toBe('CONTAINER_1');
    });
  });

  describe('輪播', () => {
    it('每張建子容器 → 建輪播容器 → 發布', async () => {
      let n = 0;
      const calls = makeFetch((call) => {
        if (call.url.includes('/media_publish')) return { json: { id: 'IG_MEDIA_2' } };
        if (call.url.includes('/media')) {
          n += 1;
          return { json: { id: `CHILD_${n}` } };
        }
        return { json: { permalink: 'https://www.instagram.com/p/DEF/' } };
      });

      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [`${IMG}?a=1`, `${IMG}?a=2`, `${IMG}?a=3`],
        caption: '輪播測試',
        pollIntervalMs: 0,
      });

      expect(r.ok).toBe(true);
      expect(r.contentId).toBe('IG_MEDIA_2');

      // 3 個子容器
      const children = calls.filter(
        (c) => c.url.includes('/media') && !c.url.includes('media_publish') && c.body.is_carousel_item === 'true'
      );
      expect(children.length).toBe(3);

      // 輪播容器
      const carousel = calls.find(
        (c) => c.url.includes('/media') && c.body.media_type === 'CAROUSEL'
      );
      expect(carousel).toBeDefined();
      expect(String(carousel?.body.children).split(',').length).toBe(3);
      expect(carousel?.body.caption).toBe('輪播測試');

      // 發布用輪播容器的 id
      const pub = calls.find((c) => c.url.includes('/media_publish'));
      expect(pub?.body.creation_id).toBe('CHILD_4');
    });

    it('forceCarousel 但只有 1 張 → 擋下', async () => {
      const calls = makeFetch(() => ({ json: {} }));
      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [IMG],
        forceCarousel: true,
        pollIntervalMs: 0,
      });
      expect(r.ok).toBe(false);
      expect(r.error).toContain('輪播至少需要');
      expect(calls.length).toBe(0);
    });
  });

  describe('失敗處理', () => {
    it('建立容器回 403 → 不可重試', async () => {
      makeFetch(() => ({
        status: 403,
        json: { error: { message: 'Missing instagram_content_publish', code: 200 } },
      }));

      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [IMG],
        pollIntervalMs: 0,
      });
      expect(r.ok).toBe(false);
      expect(r.retryable).toBe(false);
      expect(r.error).toContain('建立容器失敗');
    });

    it('發布失敗 → 不可重試', async () => {
      const calls = makeFetch((call) => {
        if (call.url.includes('/media_publish')) {
          return { status: 400, json: { error: { message: 'Container expired', code: 100 } } };
        }
        return { json: { id: 'C1' } };
      });

      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [IMG],
        pollIntervalMs: 0,
      });
      expect(r.ok).toBe(false);
      expect(r.error).toContain('發布失敗');
      expect(calls.length).toBeGreaterThan(0);
    });

    it('token 不外漏到錯誤訊息', async () => {
      makeFetch(() => ({
        status: 400,
        json: { error: { message: 'bad token TOKEN_TEST_123', code: 190 } },
      }));

      const r = await publishInstagramFeed({
        ...BASE,
        imageUrls: [IMG],
        pollIntervalMs: 0,
      });
      expect(r.ok).toBe(false);
      expect(r.error).not.toContain('TOKEN_TEST_123');
      expect(r.error).toContain('[REDACTED]');
    });
  });
});
