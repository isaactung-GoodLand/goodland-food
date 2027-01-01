/**
 * 回歸測試：DB 素材的影片在 Threads 發布後驗證不能被誤判成 IMAGE
 *
 * 為什麼需要這個測試
 * ------------------
 * 甘田的素材走 `/api/social/media/<id>` → **沒有副檔名**。
 * → 只看副檔名的判定會把影片誤判成 IMAGE → 發布後驗證比對 `media_type`
 *   就會「預期 IMAGE、實際 VIDEO」→ **成功的影片貼文被轉 needs_review**。
 *
 * ⚠️ 這是 2026-01-02 實測重現後修掉的 bug（dispatcher 路由對、驗證錯）。
 */

import { describe, expect, it } from 'vitest';

import { expectedMediaForJob } from '@/lib/social/verify-published-post';

const ASSET_VIDEO_URL = 'https://goodland-food.vercel.app/api/social/media/16';

describe('預期媒體型別判定（DB 素材的影片）', () => {
  it('已知影片網址（DB 判定過）→ 判定為 VIDEO，不是 IMAGE', () => {
    const expected = expectedMediaForJob(
      {
        media_url: ASSET_VIDEO_URL,
        media_urls: [],
        media_path: null,
        qr_code_url: null,
      },
      ASSET_VIDEO_URL
    );
    expect(expected).toEqual({ type: 'VIDEO', count: 1 });
  });

  it('影片 + 沒有配圖 → VIDEO 1 個（不是 IMAGE）', () => {
    const expected = expectedMediaForJob(
      {
        media_url: ASSET_VIDEO_URL,
        media_urls: [],
        media_path: null,
        qr_code_url: null,
      },
      ASSET_VIDEO_URL
    );
    expect(expected.type).toBe('VIDEO');
  });

  it('帶副檔名的影片網址 → 仍是 VIDEO（相容舊資料）', () => {
    const expected = expectedMediaForJob({
      media_url: 'https://example.com/a.mp4',
      media_urls: [],
      media_path: null,
      qr_code_url: null,
    });
    expect(expected.type).toBe('VIDEO');
  });

  it('純圖片（沒有影片）→ 維持 IMAGE', () => {
    const expected = expectedMediaForJob({
      media_url: 'https://goodland-food.vercel.app/api/social/media/14',
      media_urls: [],
      media_path: null,
      qr_code_url: null,
    });
    expect(expected.type).toBe('IMAGE');
  });

  it('多圖 + QR → 維持 CAROUSEL_ALBUM（輪播優先）', () => {
    const expected = expectedMediaForJob({
      media_url: null,
      media_urls: [
        'https://goodland-food.vercel.app/api/social/media/3',
        'https://goodland-food.vercel.app/api/social/media/4',
      ],
      media_path: null,
      qr_code_url: 'https://goodland-food.vercel.app/api/social/media/15',
    });
    expect(expected).toEqual({ type: 'CAROUSEL_ALBUM', count: 3 });
  });

  it('純文字 → 維持 TEXT_POST', () => {
    const expected = expectedMediaForJob({
      media_url: null,
      media_urls: [],
      media_path: null,
      qr_code_url: null,
    });
    expect(expected).toEqual({ type: 'TEXT_POST', count: 0 });
  });
});
