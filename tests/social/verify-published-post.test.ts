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
  // 🔴 2026-12-28：端點改成 `/{contentId}` → Graph 回的是**物件本身**（不是 {data:[...]}）
  //    → mock 的 payload 形狀同步改掉。
  it('輪播貼文：children 3 個 + CAROUSEL_ALBUM → 通過', async () => {
    mockGraph({
      id: '123',
      media_type: 'CAROUSEL_ALBUM',
      permalink: 'https://www.threads.com/@goodland.food/post/ABC',
      text: '在海外的香港人，終於不用出門也喝得到',
      children: { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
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
      id: '456',
      media_type: 'TEXT_POST',
      permalink: 'https://www.threads.com/@goodland.food/post/XYZ',
      text: '在海外的香港人，終於不用出門也喝得到',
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

  it('🔴 2026-12-28 regression：children 是 {data:[...]} 物件 → 數量要算對（不是 1）', async () => {
    // 實測事故：Graph 回 children 是物件不是陣列，舊碼只認 Array.isArray
    // → 輪播一律算成 1 張 → 成功的貼文被轉 needs_review
    mockGraph({
      id: '3968real',
      media_type: 'CAROUSEL_ALBUM',
      permalink: 'https://www.threads.com/@goodland.food/post/3968',
      text: '同一個原理，兩個版本！',
      children: { data: [{ id: 'x1' }, { id: 'x2' }] },
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '3968real',
      expectedMediaCount: 2,
      expectedMediaType: 'CAROUSEL_ALBUM',
    });

    expect(v.actualMediaCount).toBe(2);
    expect(v.ok).toBe(true);
  });

  it('🔴 2026-12-28 regression：children 是陣列（舊形狀）也要算對', async () => {
    mockGraph({
      id: 'arr',
      media_type: 'CAROUSEL_ALBUM',
      text: '測試',
      children: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: 'arr',
      expectedMediaCount: 4,
      expectedMediaType: 'CAROUSEL_ALBUM',
    });

    expect(v.actualMediaCount).toBe(4);
    expect(v.ok).toBe(true);
  });

  it('🔴 2026-12-28 regression：用單篇端點 /{contentId}（不是 ?ids=）', async () => {
    const spy = mockGraph({
      id: 'single',
      media_type: 'IMAGE',
      text: '測試文案',
    });

    await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: 'single',
      expectedMediaCount: 1,
      expectedMediaType: 'IMAGE',
    });

    const calledUrl = String(spy.mock.calls[0][0]);
    expect(calledUrl).toContain('/single?');
    // ⚠️ 舊碼用 ?ids= → Threads API 忽略它 → 抓到別篇貼文
    expect(calledUrl).not.toContain('ids=');
  });

  it('文案被吃掉 → 不通過', async () => {
    mockGraph({
      id: '789',
      media_type: 'IMAGE',
      permalink: 'https://www.threads.com/@goodland.food/post/Q',
      text: '',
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
      id: '999',
      media_type: 'IMAGE',
      text: '測試文案開頭在這裡',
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

  it('🔴 2026-12-28 regression：查詢欄位不能帶 media（單篇端點沒有這個欄位）', async () => {
    // 實測：帶 `media` 欄位 → Graph 回
    //   `Tried accessing nonexisting field (media)（code 100）`
    //   → 整個查詢失敗 → 每則貼文都被判成驗證失敗。
    // ⚠️ 這是「修好端點之後」才會踩到的第二個坑。
    const spy = mockGraph({ id: '123', media_type: 'TEXT_POST' });

    await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '123',
      expectedMediaCount: 0,
      expectedMediaType: 'TEXT_POST',
      expectedTextPrefix: 'x',
    });

    const url = String(spy.mock.calls[0]?.[0] ?? '');
    // ⚠️ 不能用 `toContain('media')` 判斷 —— `media_type` 本身就含 "media"
    // → 要檢查 fields 清單裡有沒有「media」這個欄位名
    const fields = new URL(url).searchParams.get('fields') ?? '';
    const fieldList = fields.split(',');
    expect(fieldList, '不該有 media 欄位').not.toContain('media');
    expect(fieldList).toContain('media_type');
    // 但要有 children（判斷輪播張數要用）
    expect(fieldList).toContain('children');
  });

  it('🔴 2026-12-28 regression：children 是 {data:[...]} → 張數要算對', async () => {
    // Graph 對輪播回的是物件 {data:[...]}，不是陣列
    mockGraph({
      id: '123',
      media_type: 'CAROUSEL_ALBUM',
      text: 'x',
      children: { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    });

    const v = await verifyPublishedPost({
      threadsUserId: '999',
      token: TOKEN,
      contentId: '123',
      expectedMediaCount: 3,
      expectedMediaType: 'CAROUSEL_ALBUM',
      expectedTextPrefix: 'x',
    });

    expect(v.actualMediaCount).toBe(3);
    expect(v.actualMediaType).toBe('CAROUSEL_ALBUM');
    expect(v.ok).toBe(true);
  });

  it('查不到貼文 → 不通過', async () => {
    // ⚠️ 單篇端點查不到時回的是「沒有 id 的空物件」或 Graph error
    //    → 兩種都要能判成「查不到」
    mockGraph({});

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
