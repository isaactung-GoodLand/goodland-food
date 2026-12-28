/**
 * 群組核准 + 軟關閉（可個別刪除）— 2026-12-28
 *
 * ⚠️ 這支測試是為了鎖住 Isaac 實際回報的兩個問題：
 *
 *   1.「核準沒成功, 但排程已經有出現了」
 *      → 群組三平台一次核准 → 其中一筆先前已核准
 *      → approveWithReplies() 對已核准的 job 會 throw
 *      → 整個 route 回 409（紅色錯誤框）
 *      → 但**前面幾筆其實已經核准並排定成功了**
 *
 *   2.「不核準的貼文也不能刪除, 請修改為可個別刪除」
 *      → 被退回（rejected）的貼文從審核台消失 → 找不到 → 無法刪
 *      → 需要一個「從佇列移除」的動作（只 UPDATE，不 DELETE 資料）
 *
 * ⚠️ 這兩個 bug **頁面不會報錯、也不會 crash**
 *    → 必須有用測試把它們釘死。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import {
  approveGroup,
  approveReplyChain,
  createDraft,
  getJob,
  listGroupJobs,
  reschedule,
  softDeleteJob,
} from '@/lib/social/queue';

const RUN_TAG = `grp-del-${Date.now()}`;

describe('群組核准：已核准的那筆不該讓整批失敗', () => {
  let groupId: string;
  let thId: number;
  let fbId: number;
  let igId: number;

  beforeAll(async () => {
    // ⚠️ IG 勾選時需要媒體 → 三筆都要有圖，否則群組層級檢查會擋（那是正確行為）
    const media = ['https://goodland-food.vercel.app/api/social/media/3'];
    const th = await createDraft({
      platform: 'threads',
      target_account_id: `${RUN_TAG}-th`,
      caption: `群組核准測試 ${RUN_TAG}`,
      content_type: 'culture',
      media_urls: media,
    });
    const fb = await createDraft({
      platform: 'facebook',
      target_account_id: `${RUN_TAG}-fb`,
      caption: `群組核准測試 ${RUN_TAG}`,
      content_type: 'culture',
      media_urls: media,
    });
    const ig = await createDraft({
      platform: 'instagram',
      target_account_id: `${RUN_TAG}-ig`,
      caption: `群組核准測試 ${RUN_TAG}`,
      content_type: 'culture',
      media_urls: media,
    });
    thId = th.id;
    fbId = fb.id;
    igId = ig.id;
    groupId = `g-${RUN_TAG}`;

    // 三筆綁同一個群組
    await pool.query(
      `UPDATE social_publish_jobs
          SET content_group_id = $2
        WHERE id = ANY($1::int[])`,
      [[thId, fbId, igId], groupId]
    );
  });

  afterAll(async () => {
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'rejected', last_error = 'test cleanup'
        WHERE id = ANY($1::int[])`,
      [[thId, fbId, igId]]
    );
  });

  it('三筆同一群組都能列出來', async () => {
    const jobs = await listGroupJobs(groupId);
    expect(jobs).toHaveLength(3);
  });

  it('其中一筆先核准 → 群組一次核准仍應成功（不丟錯）', async () => {
    // 先把 Threads 那筆核准 + 排程（模擬「先前已核准」）
    const when = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    const pre = await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'approved', approved_at = NOW(), scheduled_for = $2
        WHERE id = $1
        RETURNING id`,
      [thId, when.toISOString()]
    );
    expect(pre.rows).toHaveLength(1);

    // ⚠️ 這就是 bug 觸發點：
    //    approveGroup() 會把 fb/ig 核准成 approved，
    //    然後路由呼叫 approveReplyChain()（不碰主貼）→ 不應該 throw
    const result = await approveGroup(
      groupId,
      ['threads', 'facebook', 'instagram'],
      when
    );

    // 至少 fb + ig 要核准成功
    const okIds = result.results.filter((r) => r.ok).map((r) => r.id);
    expect(okIds).toContain(fbId);
    expect(okIds).toContain(igId);
    // 已核准的那筆（threads）不算失敗 → 不應該出現在 failed 清單
    const failed = result.results.filter((r) => !r.ok);
    expect(failed.map((f) => f.id)).not.toContain(thId);
  });

  it('核准後三筆都是 approved 且有排定時間', async () => {
    const jobs = await listGroupJobs(groupId);
    for (const j of jobs) {
      expect(j.status).toBe('approved');
      expect(j.scheduled_for).not.toBeNull();
    }
  });

  it('approveReplyChain 只改回覆、不碰主貼本身', async () => {
    // 主貼已是 approved → approveReplyChain 不應該 throw
    const replyIds = await approveReplyChain(thId);
    expect(Array.isArray(replyIds)).toBe(true);

    // 主貼狀態不變
    const main = await getJob(thId);
    expect(main?.status).toBe('approved');
  });
});

describe('軟關閉（可個別刪除未核准的貼文）', () => {
  let draftId: number;

  beforeAll(async () => {
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${RUN_TAG}-del`,
      caption: `軟關閉測試 ${RUN_TAG}`,
      content_type: 'culture',
    });
    draftId = job.id;
  });

  afterAll(async () => {
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'rejected', last_error = 'test cleanup'
        WHERE id = $1`,
      [draftId]
    );
  });

  it('draft 可以軟關閉 → status 變 deleted', async () => {
    const r = await softDeleteJob(draftId, '測試刪除');
    expect(r.ok).toBe(true);

    const job = await getJob(draftId);
    expect(job?.status).toBe('deleted');
  });

  it('⚠️ 資料本體保留（只 UPDATE，不 DELETE 資料）', async () => {
    const { rows } = await pool.query(
      `SELECT caption, content_signature FROM social_publish_jobs WHERE id = $1`,
      [draftId]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].caption).toContain(RUN_TAG);
    expect(rows[0].content_signature).toBeTruthy();
  });

  it('刪除後排定時間被清掉 → 不會再被 dispatcher 取件', async () => {
    const job = await getJob(draftId);
    expect(job?.scheduled_for).toBeNull();
  });

  it('已發布的貼文不可刪（要回清楚的錯誤）', async () => {
    const pub = await createDraft({
      platform: 'threads',
      target_account_id: `${RUN_TAG}-pub`,
      caption: `已發布測試 ${RUN_TAG}`,
      content_type: 'culture',
    });
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'published', published_at = NOW()
        WHERE id = $1`,
      [pub.id]
    );

    const r = await softDeleteJob(pub.id, '測試刪除');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('不可刪除');

    // 清理
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'rejected', last_error = 'test cleanup'
        WHERE id = $1`,
      [pub.id]
    );
  });

  it('不存在的 id → 回清楚的錯誤（不是 500）', async () => {
    const r = await softDeleteJob(999999999, '測試');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('找不到');
  });

  it('draft 排了時間也可以刪（行事曆上要能個別刪）', async () => {
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${RUN_TAG}-sched`,
      caption: `有排程的草稿 ${RUN_TAG}`,
      content_type: 'culture',
    });
    await reschedule(job.id, new Date(Date.now() + 5 * 24 * 3600 * 1000));

    const r = await softDeleteJob(job.id, '測試');
    expect(r.ok).toBe(true);

    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'rejected', last_error = 'test cleanup'
        WHERE id = $1`,
      [job.id]
    );
  });
});
