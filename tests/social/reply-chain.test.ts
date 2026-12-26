/**
 * 回覆鏈（自回串加速）的測試
 *
 * 驗證三件事：
 *   1. 回覆 job 建立後是 draft（要人工核准），且 scheduled_for 為 NULL
 *   2. claimDue **不會**取走主貼還沒發布的回覆
 *   3. 主貼發布後，延遲到了才取得到回覆
 *
 * ⚠️ 對真實 Neon dev DB。claimDue 是全域取件，
 *    測試要用 targetPrefix 隔離（見 skill: social-publish-pipeline）。
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  claimDue,
  createDraft,
  ensurePublishTable,
  markPublished,
  updateDraft,
} from '@/lib/social/queue';

const PREFIX = 'TEST_REPLY_CHAIN_';

describe('reply chain', () => {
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

  it('回覆建立後是 draft 且 scheduled_for 為 NULL', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼文字',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '回覆文字',
      reply_to_job_id: parent.id,
      reply_after_seconds: 90,
      reply_style: 'supplement',
    });

    expect(reply.status).toBe('draft');
    expect(reply.reply_to_job_id).toBe(parent.id);
    expect(reply.reply_after_seconds).toBe(90);
    expect(reply.reply_style).toBe('supplement');
    // 關鍵：scheduled_for 留 NULL → 真正的時間由 claimDue 依主貼算
    expect(reply.scheduled_for).toBeNull();
  });

  it('主貼沒發布 → 回覆不會被 claimDue 取走', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '回覆',
      reply_to_job_id: parent.id,
      reply_after_seconds: 90,
    });
    await approve(parent.id);
    await approve(reply.id);

    const claimed = await claimDue(20, ['threads'], `${PREFIX}`);
    const ids = claimed.map((j) => j.id);

    // 只應拿到主貼（回覆的主貼還沒 published）
    expect(ids).toContain(parent.id);
    expect(ids).not.toContain(reply.id);

    // 清理：把主貼標回可取件狀態
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'approved', attempts = 0 WHERE id = $1`,
      [parent.id]
    );
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'approved', attempts = 0 WHERE id = $1`,
      [reply.id]
    );
  });

  it('主貼已發布 + 延遲已過 → 回覆取得到', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '回覆',
      reply_to_job_id: parent.id,
      reply_after_seconds: 0, // 立刻可發（模擬 90 秒已過）
    });
    await approve(parent.id);
    await approve(reply.id);

    // 主貼標成 published，且 published_at = 2 分鐘前（> 90 秒）
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'published', content_id = 'test_content_id',
              published_at = NOW() - INTERVAL '2 minutes'
        WHERE id = $1`,
      [parent.id]
    );

    const claimed = await claimDue(20, ['threads'], `${PREFIX}`);
    const ids = claimed.map((j) => j.id);
    expect(ids).toContain(reply.id);
  });

  it('主貼已發布但延遲未到 → 回覆還不能發', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '回覆',
      reply_to_job_id: parent.id,
      reply_after_seconds: 3600, // 一小時後
    });
    await approve(parent.id);
    await approve(reply.id);

    // 主貼剛發布（2 秒前）→ 3600 秒的延遲還沒到
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'published', content_id = 'test_content_id',
              published_at = NOW() - INTERVAL '2 seconds'
        WHERE id = $1`,
      [parent.id]
    );

    const claimed = await claimDue(20, ['threads'], `${PREFIX}`);
    const ids = claimed.map((j) => j.id);
    expect(ids).not.toContain(reply.id);
  });

  it('updateDraft 仍能改回覆（未核准前）', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '原本的回覆',
      reply_to_job_id: parent.id,
      reply_after_seconds: 90,
    });
    const updated = await updateDraft(reply.id, { caption: '改過的回覆' });
    expect(updated.caption).toBe('改過的回覆');
    // 回覆不需要 marker
    expect(updated.caption.startsWith('[TH]')).toBe(false);
  });

  it('markPublished 不影響 reply_after_seconds', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    await markPublished(parent.id, 'cid', 'https://x/1');
    const after = await pool.query(
      `SELECT reply_after_seconds FROM social_publish_jobs WHERE id = $1`,
      [parent.id]
    );
    expect(after.rows[0].reply_after_seconds).toBeNull();
  });
});
