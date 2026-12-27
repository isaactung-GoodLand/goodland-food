/**
 * 內容群組測試 — 2026-12-27
 *
 * Isaac：
 *   「同一個內容，不要出現兩次」
 *   「能不能則貼文用在三個平台，如果可以請把三個平台做成勾選來選擇就好了，
 *     不用同一個內容被核准三次」
 *   「要注意不同平台的限制，比如字數，媒體等等的」
 *   「以最大公因數來建立」
 *
 * 覆蓋：
 *   1. 同一內容建三平台 → 共用同一個群組 id
 *   2. 一次核准整群（勾選哪些平台就核准哪些）
 *   3. 未勾選的平台 → 不動
 *   4. 群組層級的「最大公因數」限制檢查（不通過 → 一筆都不核准）
 *   5. 回覆鏈不參與群組核准（由主貼連帶處理）
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  approveGroup,
  createDraft,
  detachFromGroup,
  ensurePublishTable,
  getJob,
  listGroupJobs,
} from '@/lib/social/queue';

const PREFIX = 'TEST_GROUP_';
const IMG = 'https://goodland-food.vercel.app/threads/culture_c1.jpg';
const QR = 'https://goodland-food.vercel.app/threads/qr_coupang.png';

/**
 * ⭐ 2026-12-27：advisory lock（測試之間互斥）。
 *
 * ⚠️ 用**獨立**的 key（不是 dispatcher.test.ts 的 918_273_647）
 *    → 因為 vitest.config.ts 設了 `fileParallelism: false`（檔案序列執行）
 *    → 不需要跨檔案互斥
 *    → 而且**共用同一把 key 會有害**：同一個 process 內兩支檔案共用鎖 →
 *      dispatcher 的 beforeAll 會 `delete process.env['META_PAGE_TOKEN']` 等
 *      → 我的檔案若在同一 process 排隊執行，會繼承被清空的 env
 *      → 實測造成 6 個「缺少 token」失敗。
 *    → 用自己的 key → 只保證本檔案內 beforeAll/afterAll 的順序。
 */
const LOCK_KEY = 918_273_648; // ← 獨立 key
let lockClient: any = null;

async function clean() {
  await pool.query(
    `DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`,
    [`${PREFIX}%`]
  );
}

describe('內容群組（三平台勾選一次核准）', () => {
  beforeAll(async () => {
    await ensurePublishTable();
    lockClient = await pool.connect();
    await lockClient.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await clean();
  });

  afterAll(async () => {
    await clean();
    if (lockClient) {
      await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
      lockClient.release();
    }
    // ⚠️ 不要 pool.end() —— 同一個 process 可能還有其他 test file 在用
  });

  /** 建一則內容的三平台草稿 */
  async function makeTriplet(caption = '測試群組內容 這是一篇測試用的貼文') {
    const created = [];
    for (const platform of ['threads', 'facebook', 'instagram'] as const) {
      created.push(
        await createDraft({
          platform,
          target_account_id: `${PREFIX}${platform}`,
          media_url: IMG,
          media_path: null,
          media_urls: [IMG],
          qr_code_url: QR,
          content_type: 'culture',
          caption,
        })
      );
    }
    return created;
  }

  it('同一內容建三平台 → 共用同一個群組 id', async () => {
    await clean();
    const [th, fb, ig] = await makeTriplet();

    expect(th.content_group_id).toBeTruthy();
    expect(fb.content_group_id).toBe(th.content_group_id);
    expect(ig.content_group_id).toBe(th.content_group_id);

    // 群組裡有 3 筆
    const members = await listGroupJobs(th.content_group_id!);
    expect(members).toHaveLength(3);
    expect(members.map((m) => m.platform).sort()).toEqual([
      'facebook',
      'instagram',
      'threads',
    ]);
  });

  it('一次核准整群 → 三個平台都 approved', async () => {
    await clean();
    const [th] = await makeTriplet();
    const groupId = th.content_group_id!;

    const when = new Date(Date.now() + 30 * 60_000);
    const result = await approveGroup(
      groupId,
      ['threads', 'facebook', 'instagram'],
      when
    );

    expect(result.approved).toBe(3);
    expect(result.skipped).toBe(0);

    for (const m of await listGroupJobs(groupId)) {
      expect(m.status).toBe('approved');
    }
  });

  it('只勾兩個平台 → 第三個不動', async () => {
    await clean();
    const [th] = await makeTriplet();
    const groupId = th.content_group_id!;

    const when = new Date(Date.now() + 30 * 60_000);
    const result = await approveGroup(groupId, ['threads', 'facebook'], when);

    expect(result.approved).toBe(2);

    const members = await listGroupJobs(groupId);
    const ig = members.find((m) => m.platform === 'instagram')!;
    expect(ig.status).toBe('draft'); // ← 沒勾 → 不動
  });

  it('排定時間三平台共用同一個（回覆不算 —— 回覆的時間由主貼發布時間決定）', async () => {
    await clean();
    const [th] = await makeTriplet();
    const when = new Date(Date.now() + 45 * 60_000);
    await approveGroup(
      th.content_group_id!,
      ['threads', 'facebook', 'instagram'],
      when
    );

    const members = await listGroupJobs(th.content_group_id!);
    // ⚠️ 只算「主貼」→ 回覆的 scheduled_for 刻意是 NULL
    //    （回覆時間由主貼 published_at + delay 決定，不是核准時就排）
    const mainTimes = members
      .filter((m) => !m.reply_to_job_id)
      .map((m) => m.scheduled_for);
    expect(mainTimes).toHaveLength(3);
    expect(new Set(mainTimes).size).toBe(1); // ← 三個主貼同一個時間
    expect(mainTimes[0]).toBeTruthy();
  });

  it('IG 沒媒體 → 整組都不核准（最大公因數：勾了 IG 就需要媒體）', async () => {
    await clean();
    // 建 IG 草稿但完全沒有媒體
    const ig = await createDraft({
      platform: 'instagram',
      target_account_id: `${PREFIX}nomedia`,
      media_url: null,
      media_path: null,
      media_urls: null,
      qr_code_url: null,
      content_type: 'culture',
      caption: '沒有媒體的貼文 測試用',
    });

    const when = new Date(Date.now() + 30 * 60_000);
    const result = await approveGroup(
      ig.content_group_id!,
      ['instagram'],
      when
    );

    expect(result.approved).toBe(0);
    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].reason).toContain('媒體');

    // 狀態沒變
    expect((await getJob(ig.id))!.status).toBe('draft');
  });

  it('文字超過 Threads 的 500 → 整組都不核准', async () => {
    await clean();
    const long = '茶'.repeat(501);
    const [th] = await makeTriplet(long);

    const when = new Date(Date.now() + 30 * 60_000);
    const result = await approveGroup(
      th.content_group_id!,
      ['threads', 'facebook', 'instagram'],
      when
    );

    expect(result.approved).toBe(0);
    expect(result.results[0].reason).toContain('500');
    expect((await getJob(th.id))!.status).toBe('draft');
  });

  it('只勾 Facebook → 2200 字也通過（用該平台自己的限制）', async () => {
    await clean();
    const long = '茶'.repeat(1500);
    const [th] = await makeTriplet(long);

    const when = new Date(Date.now() + 30 * 60_000);
    const result = await approveGroup(th.content_group_id!, ['facebook'], when);

    expect(result.approved).toBe(1);
  });

  it('detachFromGroup → 移出群組（不 DELETE）', async () => {
    await clean();
    const [th, , ig] = await makeTriplet();
    const groupId = th.content_group_id!;

    const detached = await detachFromGroup(ig.id);
    expect(detached).not.toBeNull();
    expect(detached!.content_group_id).toBeNull();

    // 群組裡只剩 2 筆，但資料還在（沒有被刪）
    const members = await listGroupJobs(groupId);
    expect(members).toHaveLength(2);
    const stillThere = await getJob(ig.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere!.status).toBe('draft');
  });

  it('群組核准不會重複核准已 approved 的 job', async () => {
    await clean();
    const [th] = await makeTriplet();
    const groupId = th.content_group_id!;
    const when = new Date(Date.now() + 30 * 60_000);

    await approveGroup(groupId, ['threads'], when);
    const second = await approveGroup(groupId, ['threads', 'facebook'], when);

    // Threads 已經 approved → 不重複處理；Facebook 第一次 → 核准
    expect(second.approved).toBe(1);
    expect(second.skipped).toBeGreaterThanOrEqual(1);
  });
});
