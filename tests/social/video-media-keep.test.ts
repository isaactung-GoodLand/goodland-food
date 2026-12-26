/**
 * 影片草稿保護的測試
 *
 * ⭐ Isaac 的要求：「1253 的影片不能刪」
 *
 * 背景（2026-12-26）：
 *   #1253 / #1254 都是 Facebook 短影音草稿，媒體是 .mp4，
 *   而 media_urls 是空的（影片不是配圖）。
 *   先前有個 bug：編輯文字時把 media_urls 同步成 media_url，
 *   對影片草稿來說 = 把影片本身清成 null → 貼文發不出去（影片沒了）。
 *
 *   修法（queue.updateDraft）：
 *   原本的 media_url 是影片時 → 不同步 media_url（保留影片）。
 *
 * ⚠️ 對真實 Neon dev DB，用 targetPrefix 隔離。
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, ensurePublishTable, getJob, updateDraft } from '@/lib/social/queue';

const PREFIX = 'TEST_VIDEO_KEEP_';
const VIDEO_URL = 'https://goodland-food.vercel.app/reels/reel_TEST.mp4';

describe('影片草稿的媒體不會被刪', () => {
  beforeAll(async () => {
    await ensurePublishTable();
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`, [
      `${PREFIX}%`,
    ]);
    await pool.end();
  });

  async function clean() {
    await pool.query(`DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`, [
      `${PREFIX}%`,
    ]);
  }

  it('改文字 → media_url 保持不變（影片還在）', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}a`,
      caption: '原本的文案',
      media_url: VIDEO_URL,
      media_urls: [],
      content_type: 'product',
    });
    expect(job.media_url).toBe(VIDEO_URL);

    const updated = await updateDraft(job.id, {
      caption: '改過的文案',
      media_urls: [],
    });

    expect(updated.media_url).toBe(VIDEO_URL);
    expect(updated.caption).toBe('改過的文案');
  });

  it('改文字 + 帶 qr_code_url → media_url 仍不變', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}b`,
      caption: '原本的文案',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    const updated = await updateDraft(job.id, {
      caption: '又改過',
      media_urls: [],
      qr_code_url: 'https://goodland-food.vercel.app/threads/qr_shopee.png',
    });

    expect(updated.media_url).toBe(VIDEO_URL);
    expect(updated.qr_code_url).toBe(
      'https://goodland-food.vercel.app/threads/qr_shopee.png'
    );
  });

  it('圖片草稿：改配圖 → media_url 正常同步（不影響影片規則）', async () => {
    await clean();
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}c`,
      caption: '圖片草稿',
      media_url: 'https://goodland-food.vercel.app/threads/culture_c1.jpg',
      media_urls: ['https://goodland-food.vercel.app/threads/culture_c1.jpg'],
    });

    const updated = await updateDraft(job.id, {
      media_urls: ['https://goodland-food.vercel.app/threads/culture_c2.jpg'],
    });

    // 圖片草稿 → media_url 應該跟著第一張圖走
    expect(updated.media_url).toBe(
      'https://goodland-food.vercel.app/threads/culture_c2.jpg'
    );
  });

  it('影片草稿：完全不動媒體 → media_url 不變', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}d`,
      caption: '只改文字',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    await updateDraft(job.id, { caption: '只改文字而已' });
    const after = await getJob(job.id);
    expect(after?.media_url).toBe(VIDEO_URL);
  });

  it('影片草稿：media_urls 保持空陣列（影片不被當配圖）', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}e`,
      caption: '影片草稿',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    const updated = await updateDraft(job.id, { caption: '改了' });
    expect(updated.media_urls).toEqual([]);
    expect(updated.media_url).toBe(VIDEO_URL);
  });

  it('明確要求刪除影片 → media_url 真的被清掉', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}f`,
      caption: '影片草稿',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    const updated = await updateDraft(job.id, {
      caption: '改文字',
      remove_media_url: true,
    });

    expect(updated.media_url).toBeNull();
    expect(updated.caption).toBe('改文字');
  });

  it('刪除影片時 media_urls 不會把影片網址帶進去', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}g`,
      caption: '影片草稿',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    // 前端儲存時會同時送 media_urls: [] 與 remove_media_url: true
    const updated = await updateDraft(job.id, {
      media_urls: [],
      remove_media_url: true,
    });

    expect(updated.media_url).toBeNull();
    expect(updated.media_urls).toEqual([]);
  });

  it('替換影片 → media_url 換成新的影片網址', async () => {
    await clean();
    const job = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}h`,
      caption: '影片草稿',
      media_url: VIDEO_URL,
      media_urls: [],
    });

    const newVideo = 'https://goodland-food.vercel.app/reels/reel_NEW.mp4';
    const updated = await updateDraft(job.id, { media_url: newVideo });

    expect(updated.media_url).toBe(newVideo);
    expect(updated.media_urls).toEqual([]);
  });
});
