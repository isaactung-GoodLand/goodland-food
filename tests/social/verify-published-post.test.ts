/**
 * 發布後驗證的測試
 *
 * 涵蓋 2026-12-26 實測事故：media_urls 用「沒有副檔名」的素材 URL
 * （/api/social/media/<id>）→ 舊邏輯會掉到 TEXT 分支 → 圖片全部消失。
 *
 * 這些測試都是純邏輯 + stub fetch，不會真的發布任何貼文。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  expectedMediaForJob,
  verifyPublishedPost,
} from '@/lib/social/verify-published-post';

const TOKEN = 'test-token-123';

function mockGraph(payload: unknown) {
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    text: async () => JSON.stringify(payload),
  } as unknown as Response);
  return spy;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('expectedMediaForJob', () => {
  it('media_urls 兩張以上 → 輪播（不論有沒有副檔名）', () => {
    const r = expectedMediaForJob({
      media_urls: [
        'https://goodland-food.vercel.app/api/social/media/10',
        'https://goodland-food.vercel.app/api/social/media/9',
      ],
    });
    expect(r.type).toBe('CAROUSEL_ALBUM');
    expect(r.count).toBe(2);
  });

  it('media_urls 一張（無副檔名）→ IMAGE', () => {
    const r = expectedMediaForJob({
      media_urls: ['https://goodland-food.vercel.app/api/social/media/10'],
    });
    expect(r.type).toBe('IMAGE');
    expect(r.count).toBe(1);
  });

  it('media_urls 三張（混合有/無副檔名）→ 輪播 3 張', () => {
    const r = expectedMediaForJob({
      media_urls: [
        'https://goodland-food.vercel.app/api/social/media/10',
        'https://goodland-food.vercel.app/api/social/media/9',
        'https://goodland-food.vercel.app/threads/qr_shopee.png',
      ],
    });
    expect(r.type).toBe('CAROUSEL_ALBUM');
    expect(r.count).toBe(3);
  });

  it('media_path 是影片副檔名 → VIDEO', () => {
    const r = expectedMediaForJob({
      media_path: '/home/ihermes/gf-src/public/threads/clip.mp4',
    });
    expect(r.type).toBe('VIDEO');
    expect(r.count).toBe(1);
  });

  it('完全沒有媒體 → 純文字', () => {
    const r = expectedMediaForJob({});
    expect(r.type).toBe('TEXT_POST');
    expect(r.count).toBe(0);
  });
});

describe('verifyPublishedPost', () => {
  it('輪播貼文：children 3 個 + CAROUSEL_ALBUM → 通過', async () => {
    mockGraph({
      data: [
        {
          id: '123',
          media_type: 'CAROUSEL_ALBUM',
          permalink: 'https://www.threads.com/@goodland.food/post/ABC',
          text: '在海外的香港人，終於不用出門也喝得到',
          children: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        },
      ],
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '123',
      expectedMediaCount: 3,
      expectedMediaType: 'CAROUSEL_ALBUM',
      expectedTextPrefix: '在海外的香港人',
    });

    expect(v.ok).toBe(true);
    expect(v.actualMediaCount).toBe(3);
    expect(v.permalink).toContain('threads.com');
  });

  it('🔴 事故重現：預期輪播 3 張，實際是 TEXT_POST → 不通過', async () => {
    mockGraph({
      data: [
        {
          id: '456',
          media_type: 'TEXT_POST',
          permalink: 'https://www.threads.com/@goodland.food/post/XYZ',
          text: '在海外的香港人，終於不用出門也喝得到',
        },
      ],
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '456',
      expectedMediaCount: 3,
      expectedMediaType: 'CAROUSEL_ALBUM',
      expectedTextPrefix: '在海外的香港人',
    });

    expect(v.ok).toBe(false);
    expect(v.actualMediaCount).toBe(0);
    expect(v.problems.join(' ')).toContain('media_type 不符');
    expect(v.problems.join(' ')).toContain('媒體數量不符');
  });

  it('文案被吃掉 → 不通過', async () => {
    mockGraph({
      data: [
        {
          id: '789',
          media_type: 'IMAGE',
          permalink: 'https://www.threads.com/@goodland.food/post/Q',
          text: '',
        },
      ],
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '789',
      expectedMediaCount: 1,
      expectedMediaType: 'IMAGE',
      expectedTextPrefix: '在海外的香港人',
    });

    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('文案不符');
  });

  it('permalink 尚未回傳 → 只是提示，不算失敗', async () => {
    mockGraph({
      data: [
        {
          id: '999',
          media_type: 'IMAGE',
          text: '測試文案開頭在這裡',
        },
      ],
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '999',
      expectedMediaCount: 1,
      expectedMediaType: 'IMAGE',
      expectedTextPrefix: '測試文案開頭',
    });

    expect(v.ok).toBe(true);
    expect(v.permalink).toBeNull();
    expect(v.problems.join(' ')).toContain('permalink 尚未回傳');
  });

  it('Graph 錯誤 → 不通過', async () => {
    mockGraph({
      error: { message: 'Unsupported get request.', code: 100 },
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: 'x',
      expectedMediaCount: 1,
      expectedMediaType: 'IMAGE',
    });

    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('Graph 錯誤');
  });

  it('查不到貼文 → 不通過', async () => {
    mockGraph({ data: [] });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: 'x',
      expectedMediaCount: 1,
      expectedMediaType: 'IMAGE',
    });

    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('查不到該則貼文');
  });
});
