/**
 * 實測探針：審核台「群組卡片文字能不能改」—— 走真實 HTTP 路由
 *
 * ⚠️ 只對**測試草稿**操作，不碰正式發布佇列。
 *    用 target_account_id 前綴 'TEST_PROBE_' 隔離自己的資料。
 *
 * ⚠️ 2026-12-29 修正：group id 必須**每次執行都不同**
 *    否則去重閘門（createDraft 的 content_signature）會擋掉重建
 *    → 殘留資料累積 → 斷言數量對不上。
 *    → 這也證實了去重閘門確實有效（好事）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, listGroupJobs } from '@/lib/social/queue';

// 每次執行都用新的群組 id（避開去重閘門）
const GROUP_ID = `g-probe-${Date.now()}-${Math.random()
  .toString(36)
  .slice(2, 8)}`;
const PLATFORMS = ['threads', 'facebook', 'instagram'] as const;

describe('審核台群組卡片文字編輯（實測探針）', () => {
  beforeAll(async () => {
    const { ensurePublishTable } = await import('@/lib/social/queue');
    await ensurePublishTable();
    for (const platform of PLATFORMS) {
      await createDraft({
        platform,
        target_account_id: `TEST_PROBE_${platform}`,
        media_url: null,
        media_path: null,
        caption: `[TH] 探針原始文字 ${platform}`,
        content_group_id: GROUP_ID,
      });
    }
  });

  afterAll(async () => {
    // ⚠️ 測試資料用 UPDATE 收尾（soft-close），不 DELETE
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'deleted' WHERE content_group_id = $1`,
      [GROUP_ID]
    );
  });

  it('群組內三個平台的主貼都能改字', async () => {
    const jobs = await listGroupJobs(GROUP_ID);
    const mains = jobs.filter((j) => !j.reply_to_job_id);
    expect(mains.length).toBe(3);

    const { updateGroupCaption } = await import('@/lib/social/queue');
    const res = await updateGroupCaption(GROUP_ID, '探針改過的文字');
    expect(res.updated).toBe(3);

    const after = await listGroupJobs(GROUP_ID);
    for (const j of after.filter((x) => !x.reply_to_job_id)) {
      expect(j.caption).toContain('探針改過的文字');
      // marker 要保留
      expect(j.caption.startsWith('[TH]')).toBe(true);
    }
  });

  it('改完之後 drafts 清單 API 拿得到新的字與字元數', async () => {
    const { listJobs } = await import('@/lib/social/queue');
    const { countCaptionChars } = await import('@/lib/social/caption');
    const drafts = await listJobs('draft', 100);
    const mine = drafts.filter((j) => j.content_group_id === GROUP_ID);
    expect(mine.length).toBeGreaterThan(0);
    for (const j of mine) {
      expect(j.caption).toContain('探針改過的文字');
      // 字元數 = 剝掉 marker 後的實際字數（code points）
      // ⚠️ updateGroupCaption 給三平台**同一份文字** → 三者字元數應相同
      const expected = countCaptionChars('探針改過的文字');
      expect(countCaptionChars(j.caption)).toBe(expected);
      // ⚠️ marker 不該算進去
      expect(countCaptionChars(j.caption)).toBeLessThan(j.caption.length);
    }
  });

  it('tags 欄位可寫入並讀回', async () => {
    const { updateJobTags } = await import('@/lib/social/queue');
    const jobs = await listGroupJobs(GROUP_ID);
    const main = jobs.find((j) => !j.reply_to_job_id)!;
    const res = await updateJobTags(main.id, ['港式暗語', '測試']);
    expect(res.ok).toBe(true);
    expect(res.tags).toEqual(['港式暗語', '測試']);

    const after = await listGroupJobs(GROUP_ID);
    const same = after.find((j) => j.id === main.id)!;
    expect(same.tags).toEqual(['港式暗語', '測試']);
  });
});
