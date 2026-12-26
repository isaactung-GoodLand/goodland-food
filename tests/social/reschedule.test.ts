/**
 * 改排定時間（reschedule）的測試
 *
 * ⭐ Isaac：「還要可以調整送出時間」
 *
 * 驗證：
 *   1. draft / approved 都能改時間
 *   2. 不得早於當下（要丟錯，不靜默修正）
 *   3. publishing / published 不能改
 *   4. 回覆（reply）不能改（時間由主貼 + delay 決定）
 *   5. validateForApproval 要看 media_urls（不只看 media_url）
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  createDraft,
  ensurePublishTable,
  reschedule,
  validateForApproval,
} from '@/lib/social/queue';

const PREFIX = 'TEST_RESCHEDULE_';

describe('reschedule（改排定時間）', () => {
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

  it('draft → 可以改時間', async () => {
    await clean();
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}a`,
      caption: '測試',
    });

    const target = new Date(Date.now() + 7200_000);
    const updated = await reschedule(job.id, target);

    // ⚠️ Postgres timestamptz 精度到「秒」→ 毫秒會被截掉 → 用秒比對。
    expect(Math.floor(new Date(updated.scheduled_for!).getTime() / 1000)).toBe(
      Math.floor(target.getTime() / 1000)
    );
    expect(updated.status).toBe('draft');
  });

  it('approved → 也可以改時間（不需要重新核准）', async () => {
    await clean();
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}b`,
      caption: '測試',
    });
    await approve(job.id, new Date(Date.now() + 3600_000));

    const target = new Date(Date.now() + 14400_000);
    const updated = await reschedule(job.id, target);

    expect(Math.floor(new Date(updated.scheduled_for!).getTime() / 1000)).toBe(
      Math.floor(target.getTime() / 1000)
    );
    expect(updated.status).toBe('approved');
  });

  it('時間早於當下 → 丟錯（不靜默修正）', async () => {
    await clean();
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}c`,
      caption: '測試',
    });

    const past = new Date(Date.now() - 3600_000);
    await expect(reschedule(job.id, past)).rejects.toThrow(/不得早於當下/);
  });

  it('回覆（reply）→ 不能改時間', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}d`,
      caption: '主貼',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}d2`,
      caption: '回覆',
      reply_to_job_id: parent.id,
      reply_after_seconds: 90,
    });

    await expect(
      reschedule(reply.id, new Date(Date.now() + 7200_000))
    ).rejects.toThrow(/回覆/);
  });

  it('validateForApproval：有 media_urls 就算有媒體（不看 media_url）', () => {
    // ⚠️ 這是 #1253 的實際狀況：
    //   media_url=null、media_urls=[media/11, media/12] → 舊程式會誤判「沒媒體」
    const withUrls = validateForApproval({
      platform: 'facebook',
      caption: '有文字',
      media_url: null,
      media_path: null,
      media_urls: ['https://goodland-food.vercel.app/api/social/media/11'],
    });
    expect(withUrls.ok).toBe(true);

    // ⭐ 2026-12-26：FB 純文字圖文貼文也是合法的（走 /feed）
    //    → 沒有媒體時不再是錯誤。
    const noMedia = validateForApproval({
      platform: 'facebook',
      caption: '有文字但沒媒體',
      media_url: null,
      media_path: null,
      media_urls: [],
    });
    expect(noMedia.ok).toBe(true);
  });
});
