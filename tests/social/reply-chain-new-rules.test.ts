/**
 * 回覆鏈（自回串）的新規則測試 — 2026-12-27
 *
 * Isaac 重新定調：
 *   「在發文後同時馬上貼第一個回覆，在設定時 15 分鐘發第二個不同內容的回覆，
 *     後續不用再發新的」
 *
 * 覆蓋三件事：
 *   1. 回覆鏈**只有兩則**：立刻（0 秒）+ 15 分鐘（900 秒）
 *   2. 回覆**不帶媒體**（純文字自回覆，不會被發成帶圖貼文）
 *   3. 「立刻」那則在主貼發布後**同一個 dispatcher 批次**就被取走
 *      （claimImmediateReplies），不用等下一輪 cron
 *
 * ⚠️ 對真實 Neon **測試庫**（gf_test）。claimDue 是全域取件，
 *    測試要用 targetPrefix 隔離（見 skill: goodland-test-db-isolation）。
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  approveWithReplies,
  claimDue,
  claimImmediateReplies,
  createDraft,
  ensurePublishTable,
  getJob,
  markPublished,
} from '@/lib/social/queue';
import { createReplyChain, REPLY_CHAIN_PLAN } from '@/lib/social/reply-chain';

const PREFIX = 'TEST_REPLY_NEW_';

describe('reply chain（2026-12-27 新規則）', () => {
  beforeAll(async () => {
    await ensurePublishTable();
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`, [
      `${PREFIX}%`,
    ]);
  });

  async function clean() {
    await pool.query(`DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`, [
      `${PREFIX}%`,
    ]);
  }

  it('回覆鏈只有兩則：立刻（0 秒）+ 15 分鐘（900 秒）', () => {
    expect(REPLY_CHAIN_PLAN).toHaveLength(2);
    expect(REPLY_CHAIN_PLAN[0].afterSeconds).toBe(0);
    expect(REPLY_CHAIN_PLAN[1].afterSeconds).toBe(900);
    // 兩則的敘事角色不同 → 會用到不同模板庫 → 內容必然不同
    expect(REPLY_CHAIN_PLAN[0].role).not.toBe(REPLY_CHAIN_PLAN[1].role);
  });

  it('建立出來的回覆是純文字（不帶媒體）', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼文字',
      media_url: 'https://example.test/photo.jpg',
      media_urls: ['https://example.test/photo.jpg'],
    });

    const replies = await createReplyChain(parent.id, '主貼文字', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: 'https://example.test/photo.jpg',
      media_path: null,
    });

    expect(replies).toHaveLength(2);

    for (const r of replies) {
      const job = await getJob(r.jobId);
      expect(job).not.toBeNull();
      // ⚠️ 核心：回覆不能有媒體（否則會被發成帶圖貼文）
      expect(job!.media_url, `reply ${r.jobId} media_url`).toBeNull();
      expect(job!.media_path, `reply ${r.jobId} media_path`).toBeNull();
      expect(job!.media_urls, `reply ${r.jobId} media_urls`).toEqual([]);
      expect(job!.qr_code_url, `reply ${r.jobId} qr`).toBeNull();
      expect(job!.content_type).toBe('reply');
      expect(job!.status).toBe('draft');
      // 回覆不自己排時間 → 時間由主貼 + delay 決定
      expect(job!.scheduled_for).toBeNull();
    }
  });

  it('兩則回覆的內容不同', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼文字',
    });

    const replies = await createReplyChain(parent.id, '主貼文字', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: null,
      media_path: null,
    });

    expect(replies).toHaveLength(2);
    expect(replies[0].text).not.toBe(replies[1].text);
    expect(replies[0].templateId).not.toBe(replies[1].templateId);
  });

  it('「立刻」那則：主貼發布後同一批次就被取走（不必等下一輪 cron）', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const replies = await createReplyChain(parent.id, '主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: null,
      media_path: null,
    });

    // 連帶核准（核准主貼 → 回覆也 approved）
    const { replyIds } = await approveWithReplies(parent.id);
    expect(replyIds).toHaveLength(2);

    const immediate = replies.find((r) => r.afterSeconds === 0)!;
    const later = replies.find((r) => r.afterSeconds === 900)!;

    // 主貼發布成功
    await markPublished(parent.id, 'cid_main', null);

    // ⭐ 立刻那則 → claimImmediateReplies 取得到
    const claimedNow = await claimImmediateReplies(parent.id);
    const nowIds = claimedNow.map((j) => j.id);
    expect(nowIds).toContain(immediate.jobId);
    expect(nowIds).not.toContain(later.jobId);

    // 15 分鐘那則 → claimDue 現在還取不到（延遲未到）
    const claimedDue = await claimDue(20, ['threads'], `${PREFIX}`);
    const dueIds = claimedDue.map((j) => j.id);
    expect(dueIds).not.toContain(later.jobId);
  });

  it('15 分鐘那則：主貼發布滿 15 分鐘後才發', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const replies = await createReplyChain(parent.id, '主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: null,
      media_path: null,
    });
    await approveWithReplies(parent.id);

    const later = replies.find((r) => r.afterSeconds === 900)!;

    // 主貼剛發布（2 秒前）→ 900 秒還沒到
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'published', content_id = 'cid_main',
              published_at = NOW() - INTERVAL '2 seconds'
        WHERE id = $1`,
      [parent.id]
    );

    const claimed = await claimDue(20, ['threads'], `${PREFIX}`);
    expect(claimed.map((j) => j.id)).not.toContain(later.jobId);

    // 改成 16 分鐘前 → 現在取得到
    await pool.query(
      `UPDATE social_publish_jobs
          SET published_at = NOW() - INTERVAL '16 minutes'
        WHERE id = $1`,
      [parent.id]
    );

    const claimed2 = await claimDue(20, ['threads'], `${PREFIX}`);
    expect(claimed2.map((j) => j.id)).toContain(later.jobId);
  });

  it('核准主貼會連帶核准它的回覆鏈（approveWithReplies）', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const replies = await createReplyChain(parent.id, '主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: null,
      media_path: null,
    });

    // 先確認回覆是 draft
    for (const r of replies) {
      expect((await getJob(r.jobId))!.status).toBe('draft');
    }

    const { job, replyIds } = await approveWithReplies(parent.id);
    expect(job.status).toBe('approved');
    expect(replyIds).toHaveLength(2);

    for (const id of replyIds) {
      expect((await getJob(id))!.status).toBe('approved');
    }
  });

  it(
    'approveWithReplies 不會連帶核准「別的主貼」的回覆',
    // ⭐ 2026-12-28：approveWithReplies() 現在會先「確保有回覆鏈」（可能補建）
    //    → 多了 DB 寫入 → 這支實測 24.8 秒，會撞到預設 30 秒 timeout
    //    → 明確給 90 秒。（邏輯沒壞，只是變慢了。）
    { timeout: 90_000 },
    async () => {
      await clean();
      const p1 = await createDraft({
        platform: 'threads',
        target_account_id: `${PREFIX}parent`,
        caption: '主貼一',
      });
      const p2 = await createDraft({
        platform: 'threads',
        target_account_id: `${PREFIX}parent`,
        caption: '主貼二',
      });
      const replies2 = await createReplyChain(p2.id, '主貼二', {
        platform: 'threads',
        target_account_id: `${PREFIX}parent`,
        media_url: null,
        media_path: null,
      });

      await approveWithReplies(p1.id);

      // p2 的回覆不該被連帶核准
      for (const r of replies2) {
        expect((await getJob(r.jobId))!.status).toBe('draft');
      }
    }
  );

  it('只核准主貼（approve）不會動到回覆（相容舊行為）', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      caption: '主貼',
    });
    const replies = await createReplyChain(parent.id, '主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}parent`,
      media_url: null,
      media_path: null,
    });

    await approve(parent.id);

    for (const r of replies) {
      expect((await getJob(r.jobId))!.status).toBe('draft');
    }
  });
});
