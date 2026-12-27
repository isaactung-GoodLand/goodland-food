/**
 * 社群發布佇列測試 — 對真實 Neon dev DB
 *
 * 覆蓋狀態機的每一條轉移,特別是核心安全性質:
 * **draft 絕對不會被 claimDue 取到**(未經人工核准不得發布)。
 *
 * 測試會在 social_publish_jobs 建立自己的資料,
 * 結束後以 target_account_id 前綴 'TEST_QUEUE_' 一律 DELETE 掉。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  claimDue,
  createDraft,
  ensurePublishTable,
  getJob,
  listJobs,
  markFailed,
  markPublished,
  queueSize,
  reject,
  setNeedsReview,
} from '@/lib/social/queue';

const TAG = 'TEST_QUEUE_';
const createdIds: number[] = [];

/**
 * 測試之間用 advisory lock 互斥。
 *
 * 這個檔案會操作共用的 social_publish_jobs 表,
 * 如果有另一個 vitest process 同時在跑(例如全跑一次 suite),
 * 兩邊的 claimDue 會互相搶 job —— 那是測試之間的干擾,不是被測程式碼的問題。
 */
const LOCK_KEY = 918_273_645;
let lockClient: any = null;

/** 建立一筆草稿並記下 id(方便清理)。 */
async function draft(caption = '測試貼文') {
  const job = await createDraft({
    platform: 'facebook',
    target_account_id: `${TAG}${Math.random().toString(36).slice(2, 10)}`,
    media_path: '/tmp/test.mp4',
    caption,
  });
  createdIds.push(job.id);
  return job;
}

/**
 * 核准並取件某一筆 job。
 *
 * claimDue 是全域取件(FOR UPDATE SKIP LOCKED),會拿到所有 approved 的 job,
 * 所以這裡要一直取到自己的那一筆為止 —— 測試才不受佇列裡其他 job 影響。
 */
async function approveAndClaim(jobId: number) {
  await approve(jobId);
  return claimMine(jobId);
}

/**
 * 只取件指定的 job(不重新核准)。
 *
 * 用於驗證「retryable 失敗後狀態自動回到 approved」這條路徑。
 */
async function claimMine(jobId: number) {
  for (let i = 0; i < 20; i++) {
    const claimed = await claimDue(50, undefined, TAG);
    const mine = claimed.find((c) => c.id === jobId);
    if (mine) return mine;
    if (claimed.length === 0) break;
  }
  throw new Error(`取不到 job ${jobId}`);
}

beforeAll(async () => {
  await ensurePublishTable();
  // 取得互斥鎖,避免與其他 vitest process 同時操作同一張表
  lockClient = await pool.connect();
  await lockClient.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
});

afterAll(async () => {
  // 只刪掉自己建立的測試資料
  await pool.query(
    `DELETE FROM social_publish_jobs WHERE id = ANY($1) OR target_account_id LIKE $2`,
    [createdIds, `${TAG}%`]
  );
  if (lockClient) {
    await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    lockClient.release();
  }
  // ⚠️ 不要 pool.end() —— 同一個 process 可能還有其他 test file 在用這個 pool
});

describe('社群發布佇列(真實 Neon dev DB)', () => {
  it('1. createDraft 建立後 status=draft', async () => {
    const job = await draft();
    expect(job.id).toBeGreaterThan(0);
    expect(job.status).toBe('draft');
    expect(job.attempts).toBe(0);
    expect(job.approved_at).toBeNull();
    expect(job.published_at).toBeNull();
    expect(job.caption).toBe('測試貼文');
  });

  it('2. ⚠️ draft 不能被 claimDue 取到(核心安全)', async () => {
    const job = await draft();
    // 這個 case 要確認「整個佇列裡都沒有 draft 被取到」。
    //
    // ⚠️ 2026-12-26：原本這裡用全域取件 claimDue(10)（刻意不加 prefix）。
    //    但全域取件會撈走**正式站已核准排程的貼文**（#1253 / #3031~#3033）
    //    → 測試會把正式排程的貼文標成 publishing / needs_review → 隱性地雷。
    //
    //    → 改用 onlyIds 白名單鎖定自己那一筆，
    //      驗證邏輯完全不變（這一筆是 draft → 不該被取到），
    //      但不會碰到任何別人的資料。
    const claimed = await claimDue(10, undefined, undefined, [job.id]);
    expect(claimed.map((c) => c.id)).not.toContain(job.id);

    const after = await getJob(job.id);
    expect(after!.status).toBe('draft');
  });

  it('3. approve 後 status=approved 且 approved_at 有值', async () => {
    const job = await draft();
    const approved = await approve(job.id);
    expect(approved.status).toBe('approved');
    expect(approved.approved_at).not.toBeNull();
    expect(new Date(approved.approved_at!).getTime()).toBeGreaterThan(0);
  });

  it('4. approve 一個 draft 以外的狀態會失敗', async () => {
    const job = await draft();
    // ⚠️ 2026-12-27：必須先 claim（status='publishing'）。
    // markPublished / setNeedsReview / markFailed 現在都要求 status='publishing'
    // （樂觀鎖 → 防止 lost update 讓 status 在 approved / needs_review 之間來回跳，
    //   實測讓 attempts 累積到 47，每 15 分鐘被重撈一次）。
    await approveAndClaim(job.id);
    await markPublished(job.id, 'fb_dup', 'https://fb.com/reel/dup');

    // published 的 job 不該再被核准(避免重複發佈)
    await expect(approve(job.id)).rejects.toThrow();

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
    expect(after!.published_at).not.toBeNull();
  });

  it('5. rejected 可以再 approve', async () => {
    const job = await draft();
    const rejected = await reject(job.id, '文案要改');
    expect(rejected.status).toBe('rejected');
    expect(rejected.last_error).toBe('文案要改');

    const approved = await approve(job.id);
    expect(approved.status).toBe('approved');
    expect(approved.approved_at).not.toBeNull();
  });

  it('6. claimDue 只取 approved 的', async () => {
    const d = await draft();
    const a = await draft();
    await approve(a.id);

    const claimed = await claimDue(50, undefined, TAG);
    expect(claimed.map((c) => c.id)).toContain(a.id);
    expect(claimed.map((c) => c.id)).not.toContain(d.id);
    for (const c of claimed) {
      expect(c.status).toBe('publishing');
    }
  });

  it('6b. ⚠️ claimDue 不取排程時間未到的 job(定時發布的安全閘門)', async () => {
    // 未來排程 → 不該被取到
    const future = await draft();
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'approved', scheduled_for = NOW() + INTERVAL '1 day'
        WHERE id = $1`,
      [future.id]
    );

    // 過去排程 → 應該被取到
    const past = await draft();
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'approved', scheduled_for = NOW() - INTERVAL '1 day'
        WHERE id = $1`,
      [past.id]
    );

    const claimed = await claimDue(50, undefined, TAG);
    const ids = claimed.map((c) => c.id);

    expect(ids).not.toContain(future.id);
    expect(ids).toContain(past.id);
  });

  it('7. claimDue 後 status 變 publishing 且 attempts+1', async () => {
    const job = await draft();
    const mine = await approveAndClaim(job.id);

    expect(mine.status).toBe('publishing');
    expect(mine.attempts).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('publishing');
  });

  it('8. markPublished 設定 content_id/permalink/published_at', async () => {
    const job = await draft();
    await approveAndClaim(job.id);

    await markPublished(job.id, 'fb_123456', 'https://fb.com/reel/123456');
    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
    expect(after!.content_id).toBe('fb_123456');
    expect(after!.permalink).toBe('https://fb.com/reel/123456');
    expect(after!.published_at).not.toBeNull();
  });

  it('9. markFailed retryable 且 attempts<max → 回到 approved', async () => {
    const job = await draft();
    await approveAndClaim(job.id); // attempts = 1

    await markFailed(job.id, '暫時性網路錯誤', true, 3);
    const after = await getJob(job.id);
    expect(after!.status).toBe('approved');
    expect(after!.last_error).toBe('暫時性網路錯誤');
    expect(after!.retryable).toBe(true);
    expect(after!.attempts).toBe(1);
  });

  it('10. markFailed retryable 但 attempts 達上限 → needs_review', async () => {
    const job = await draft();
    await approveAndClaim(job.id); // attempts = 1
    await markFailed(job.id, '第一次失敗', true, 3); // 回到 approved, attempts=1

    // 注意：markFailed(retryable) 已把狀態退回 'approved'，
    // 不需要再 approve 一次（approve 只接受 draft/rejected）。
    // 直接取件即可，這也驗證了「retryable 失敗會自動回到待發布佇列」。
    const second = await claimMine(job.id); // attempts = 2

    await markFailed(job.id, '最後一次失敗', true, 2); // attempts(2) 已達上限
    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.attempts).toBe(2);
  });

  it('11. markFailed 不可 retry → needs_review', async () => {
    const job = await draft();
    await approveAndClaim(job.id);

    await markFailed(job.id, '權限不足', false, 3);
    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.retryable).toBe(false);
    expect(after!.last_error).toBe('權限不足');
  });

  it('12. setNeedsReview 直接轉 needs_review', async () => {
    const job = await draft();
    await approveAndClaim(job.id);

    await setNeedsReview(job.id, '需要人工確認');
    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toBe('需要人工確認');
  });

  it('12b. ⚠️ needs_review 的 job 不會被 claimDue 取到(2026-12-27 回歸測試)', async () => {
    // 故事：#3969 / #3970 的 attempts 累積到 47，status 在 needs_review 與 approved
    // 之間回來跳，每 15 分鐔被重擷一次。
    // 根因：lost update（狀態更新沒有 status 條件）+ claimDue 外層 UPDATE 沒有自己的條件。
    const job = await draft();
    await approveAndClaim(job.id); // status = publishing

    // 先認為 needs_review（伪装是「已寫理」的狀態）
    await setNeedsReview(job.id, '人工確認中');
    const afterReview = await getJob(job.id);
    expect(afterReview!.status).toBe('needs_review');

    // 其他 job 可能被取下去，反复取不到就完掉
    for (let i = 0; i < 5; i++) {
      const claimed = await claimDue(50, undefined, TAG);
      const mine = claimed.find((c) => c.id === job.id);
      if (mine) {
        throw new Error(`懂權：needs_review 的 job #\${job.id} 被 claimDue 取到（status=\${mine.status}）`);
      }
      if (claimed.length === 0) break;
    }

    const final = await getJob(job.id);
    expect(final!.status).toBe('needs_review');
    expect(final!.attempts).toBe(1); // 沒被重复取件
  });

  it('13. listJobs 依 status 過濾', async () => {
    const d = await draft();
    const a = await draft();
    await approve(a.id);

    const drafts = await listJobs('draft', 200);
    expect(drafts.map((j) => j.id)).toContain(d.id);
    expect(drafts.map((j) => j.id)).not.toContain(a.id);

    const approved = await listJobs('approved', 200);
    expect(approved.map((j) => j.id)).toContain(a.id);
    expect(approved.map((j) => j.id)).not.toContain(d.id);
  });

  it('14. queueSize 依 status 統計', async () => {
    const before = await queueSize('draft');
    const job = await draft();
    const after = await queueSize('draft');
    expect(after).toBe(before + 1);

    // 自己建立的這筆一定在草稿裡
    const own = await listJobs('draft', 500);
    expect(own.map((j) => j.id)).toContain(job.id);

    const all = await queueSize();
    expect(all).toBeGreaterThanOrEqual(after);
  });

  it('15. reject 只接受 draft/approved', async () => {
    const job = await draft();
    await approveAndClaim(job.id); // publishing
    await expect(reject(job.id)).rejects.toThrow();

    const after = await getJob(job.id);
    expect(after!.status).toBe('publishing');
  });

  it('16. claimDue 不取 attempts 已達上限的 job', async () => {
    const job = await draft();
    await approve(job.id);
    // 把 attempts 拉到上限
    await pool.query(
      `UPDATE social_publish_jobs SET attempts = max_attempts WHERE id = $1`,
      [job.id]
    );
    // ⚠️ 2026-12-26：改用 onlyIds 白名單（原本是全域取件 claimDue(10)）
    //    → 全域取件會撈走正式站已核准排程的貼文（隱性地雷）。
    const claimed = await claimDue(10, undefined, undefined, [job.id]);
    expect(claimed.map((c) => c.id)).not.toContain(job.id);

    const after = await getJob(job.id);
    expect(after!.status).toBe('approved');
    expect(after!.attempts).toBe(3);
  });
});
