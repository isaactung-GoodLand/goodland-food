/**
 * 社群發布 dispatcher 測試 — 對真實 Neon dev DB
 *
 * 覆蓋重點
 * --------
 * 1. 核心安全性質:**draft 絕對不會被 dispatch 送出**(未經人工核准不得發布)
 * 2. approved 的 job 會被送出,成功 → published
 * 3. 失敗時 retryable 的判斷有被正確傳到 markFailed
 * 4. 缺 token / 缺 target id / 缺媒體 → needs_review(不可重試)
 * 5. 單筆丟例外不會讓整批中止
 * 6. platforms / limit 參數有生效
 *
 * 為什麼要 mock 三個 publisher
 * ---------------------------
 * 這台機器的 token 只有 messaging 權限,沒有發布權限,實測會回 code=10。
 * 而且端到端發布在測試環境不可能成功,所以三個 publisher 一律 mock,
 * 測試的是 **dispatcher 的流程邏輯**,不是 Meta 的 API。
 *
 * 測試資料一律用 target_account_id 前綴 'TEST_DISPATCH_' 標記,結束後清除。
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  createDraft,
  ensurePublishTable,
  getJob,
} from '@/lib/social/queue';
import { dispatchPublishes, getTargetAccountId, resolveToken } from '@/lib/social/dispatcher';
import { publishFacebookReel } from '@/lib/social/publish-facebook';
import { publishFacebookFeed } from '@/lib/social/publish-facebook-feed';
import { publishInstagramReel } from '@/lib/social/publish-instagram';
import { publishInstagramFeed } from '@/lib/social/publish-instagram-feed';
import { publishThreadsPost } from '@/lib/social/publish-threads';
import { publishThreadsCarousel } from '@/lib/social/publish-threads-carousel';

// ─────────────────────────────────────────────────────────────
// Mock:publisher 模組(避免真的打 Meta)
//
// ⚠️ 2026-12-26：FB 與 IG 各有兩條路（Reel/影片 vs 圖文），
//    Threads 也有單則 vs 輪播 → 全部都要 mock，
//    否則 dispatcher 會真的去打 Meta API。
// ─────────────────────────────────────────────────────────────

vi.mock('@/lib/social/publish-facebook', () => ({
  publishFacebookReel: vi.fn(),
}));

vi.mock('@/lib/social/publish-facebook-feed', () => ({
  publishFacebookFeed: vi.fn(),
}));

vi.mock('@/lib/social/publish-instagram', () => ({
  publishInstagramReel: vi.fn(),
}));

vi.mock('@/lib/social/publish-instagram-feed', () => ({
  publishInstagramFeed: vi.fn(),
}));

vi.mock('@/lib/social/publish-threads', () => ({
  publishThreadsPost: vi.fn(),
}));

vi.mock('@/lib/social/publish-threads-carousel', () => ({
  publishThreadsCarousel: vi.fn(),
}));

/**
 * ⚠️ 2026-12-26 補 mock：發布後驗證模組。
 *
 * 為什麼需要：
 *   dispatcher 在 Threads 發布成功後會呼叫 `verifyPublishedPost()`，
 *   那支模組會**真的**打 graph.threads.net 拉貼文的 media 欄位。
 *   測試用的是假 token（FAKE_TOKEN）→ API 必然失敗 → 驗證不通過
 *   → job 被轉 needs_review → 斷言「published === 1」全數失敗。
 *
 *   這是**測試隔離漏洞**：測試不該打真實 API。
 *   （2026-12-26 實測：Threads 4 個 case 全掛，FB/IG 卻全過 ——
 *    因為只有 Threads 有發布後驗證這一步。）
 */
vi.mock('@/lib/social/verify-published-post', () => ({
  verifyPublishedPost: vi.fn(async () => ({
    ok: true,
    permalink: 'https://www.threads.net/@goodland.food/post/MOCK',
    actualMediaType: 'IMAGE',
    actualMediaCount: 1,
    problems: [] as string[],
  })),
  expectedMediaForJob: vi.fn(() => ({ type: 'IMAGE', count: 1 })),
}));

const fbMock = vi.mocked(publishFacebookReel);
const fbFeedMock = vi.mocked(publishFacebookFeed);
const igMock = vi.mocked(publishInstagramReel);
const igFeedMock = vi.mocked(publishInstagramFeed);
const thMock = vi.mocked(publishThreadsPost);
const thCarouselMock = vi.mocked(publishThreadsCarousel);

// ─────────────────────────────────────────────────────────────
// 測試基礎建設
// ─────────────────────────────────────────────────────────────

// ⚠️ 前綴必須與 queue.test.ts 的 'TEST_QUEUE_' 區隔開。
// 兩個檔案都會 DELETE 自己的測試資料；若前綴相同，dispatcher 的清理
// 會把 queue 測試剛建立的 job 一併刪掉 → queue 的「取不到 job」失敗。
const TAG = 'TEST_DISPATCH_';

/** 測試用假 token(不是真的 token,只是長度像樣的佔位字串) */
const FAKE_TOKEN = 'EAA_FAKE_TOKEN_FOR_DISPATCHER_TEST_000';

/**
 * 測試之間用 advisory lock 互斥。
 *
 * 這個檔案會操作共用的 social_publish_jobs 表,
 * 如果有另一個 vitest process 同時在跑(例如全跑一次 suite),
 * 兩邊的 claimDue 會互相搶 job —— 那是測試之間的干擾,不是被測程式碼的問題。
 *
 * ⚠️ 用與 queue.test.ts **相同** 的 key,兩支測試檔才真的互斥。
 */
// ⚠️ 必須與 queue.test.ts 的 918_273_645 區隔 —— 兩者操作同一張
// social_publish_jobs 表，共用同一把鎖會讓後取得者一直等。
const LOCK_KEY = 918_273_647;
let lockClient: any = null;

/** 建立一筆草稿並記下 id(方便清理)。 */
async function draft(opts: {
  platform?: 'facebook' | 'instagram' | 'threads';
  mediaPath?: string | null;
  mediaUrl?: string | null;
  mediaUrls?: string[];
  caption?: string;
  targetAccountId?: string;
}) {
  const job = await createDraft({
    platform: opts.platform ?? 'facebook',
    target_account_id:
      opts.targetAccountId ?? `${TAG}${Math.random().toString(36).slice(2, 10)}`,
    media_path: opts.mediaPath ?? null,
    media_url: opts.mediaUrl ?? null,
    media_urls: opts.mediaUrls ?? null,
    caption: opts.caption ?? '測試貼文',
  });
  return job;
}

/**
 * 清掉本檔案建立的所有測試資料,確保每個 case 都從乾淨的佇列開始。
 *
 * 清理條件有三個(OR):
 *  1. target_account_id 有 TAG 前綴 —— 一般測試建立的 job
 *  2. caption = '沒有目標帳號' —— case 7 刻意把 target_account_id 清成空字串
 *     來模擬「沒有目標帳號」,該筆沒有前綴可抓,只能用 caption 認。
 *  3. ⚠️ 2026-12-27 補的：target_account_id = 'PENDING_OAUTH'
 *     —— case 15c 刻意用佔位 target id 測「不會拿去打 API」，
 *     那筆既沒有 TAG 前綴、caption 也不是「沒有目標帳號」
 *     → 原本 cleanup 抓不到 → 殘留在測試庫
 *     → 下一次「全域取件」的測試（沒有 targetPrefix 的那種）會撿到它
 *     → 實測造成「limit 參數生效」失敗（claimed 3 筆而不是 1 筆）。
 */
async function cleanup() {
  await pool.query(
    `DELETE FROM social_publish_jobs
      WHERE target_account_id LIKE $1
         OR caption = '沒有目標帳號'
         OR target_account_id = 'PENDING_OAUTH'`,
    [`${TAG}%`]
  );
}

beforeAll(async () => {
  await ensurePublishTable();
  lockClient = await pool.connect();
  await lockClient.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);

  // 確保環境裡沒有真的 token —— 「缺 token」的測試才測得到
  for (const k of [
    'META_PAGE_TOKEN',
    'META_IG_TOKEN',
    'META_THREADS_TOKEN',
    'FB_PAGE_ACCESS_TOKEN',
    'META_PAGE_ID',
    'META_IG_ID',
    'META_THREADS_ID',
    'FB_PAGE_ID',
    'IG_ACCOUNT_ID',
    'THREADS_USER_ID',
  ]) {
    delete process.env[k];
  }
});

afterAll(async () => {
  await cleanup();
  if (lockClient) {
    await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    lockClient.release();
  }
  // ⚠️ 不要 pool.end() —— 同一個 process 可能還有其他 test file 在用這個 pool
});

beforeEach(async () => {
  await cleanup();
  vi.clearAllMocks();

  // 預設：publisher 全部成功
  fbMock.mockResolvedValue({
    ok: true,
    contentId: 'fb_content_1',
    permalink: 'https://fb.example/reel/1',
    error: null,
    retryable: false,
    stages: [],
  });
  igMock.mockResolvedValue({
    ok: true,
    contentId: 'ig_content_1',
    permalink: 'https://ig.example/reel/1',
    error: null,
    retryable: false,
    stages: [],
  });
  thMock.mockResolvedValue({
    ok: true,
    contentId: 'th_content_1',
    permalink: null,
    error: null,
    retryable: false,
    stages: [],
  });
  fbFeedMock.mockResolvedValue({
    ok: true,
    contentId: 'fb_feed_1',
    permalink: 'https://fb.example/feed/1',
    error: null,
    retryable: false,
    stages: [],
    kind: null,
  });
  igFeedMock.mockResolvedValue({
    ok: true,
    contentId: 'ig_feed_1',
    permalink: 'https://ig.example/p/1',
    error: null,
    retryable: false,
    stages: [],
    kind: null,
  });
  thCarouselMock.mockResolvedValue({
    ok: true,
    contentId: 'th_carousel_1',
    permalink: null,
    error: null,
    retryable: false,
    stages: [],
  });
});

// ─────────────────────────────────────────────────────────────
// 測試
// ─────────────────────────────────────────────────────────────

describe('社群發布 dispatcher(真實 Neon dev DB)', () => {
  it('1. ⚠️ draft 不會被 dispatch(核心安全:未核准不發布)', async () => {
    const d = await draft({ caption: '未核准的貼文' });
    // 沒有 approve → 狀態還是 draft

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.claimed).toBe(0);
    expect(fbMock).not.toHaveBeenCalled();

    const after = await getJob(d.id);
    expect(after!.status).toBe('draft');
  });

  it('2. approved 的會被 dispatch,成功後狀態變 published', async () => {
    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.claimed).toBe(1);
    expect(summary.published).toBe(1);
    expect(summary.failed).toBe(0);
    expect(fbMock).toHaveBeenCalledTimes(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
    expect(after!.content_id).toBe('fb_content_1');
    expect(after!.permalink).toBe('https://fb.example/reel/1');
    expect(after!.published_at).not.toBeNull();
  });

  it('3. 發布失敗且 retryable → 回到 approved 等下次重試', async () => {
    fbMock.mockResolvedValue({
      ok: false,
      contentId: null,
      permalink: null,
      error: '速率限制(Code 4)',
      retryable: true,
      stages: [],
    });

    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.failed).toBe(1);
    expect(summary.published).toBe(0);
    expect(summary.results[0].error).toContain('速率限制');

    const after = await getJob(job.id);
    // retryable 且 attempts(1) 還沒到上限 → 自動回到 approved
    expect(after!.status).toBe('approved');
    expect(after!.retryable).toBe(true);
    expect(after!.last_error).toContain('速率限制');
  });

  it('4. 發布失敗且不可 retry → needs_review', async () => {
    fbMock.mockResolvedValue({
      ok: false,
      contentId: null,
      permalink: null,
      error: '權限不足(Code 10)',
      retryable: false,
      stages: [],
    });

    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.failed).toBe(1);
    expect(summary.needsReview).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.retryable).toBe(false);
    expect(after!.last_error).toContain('權限不足');
  });

  it('5. publish 回 ok=false 時錯誤訊息有被帶到 markFailed', async () => {
    fbMock.mockResolvedValue({
      ok: false,
      contentId: null,
      permalink: null,
      error: 'Meta 回應缺少 video_id',
      retryable: false,
      stages: [],
    });

    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    const after = await getJob(job.id);
    expect(after!.last_error).toContain('Meta 回應缺少 video_id');
    expect(after!.status).toBe('needs_review');
  });

  it('6. 缺 token → needs_review,而且不會呼叫 publisher', async () => {
    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    // 不注入 token,環境裡也沒有 → 應該被擋下
    const summary = await dispatchPublishes({ targetPrefix: TAG });

    expect(fbMock).not.toHaveBeenCalled();
    expect(summary.claimed).toBe(1);
    expect(summary.needsReview).toBe(1);
    expect(summary.results[0].error).toContain('token');

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('token');
  });

  it('7. 缺 target id → needs_review,而且不會呼叫 publisher', async () => {
    // target_account_id 是 NOT NULL,只能塞空字串來模擬「沒有目標帳號」。
    // 但空字串沒有 TAG 前綴 → 清理機制抓不到 → 每次跑都會在 DB 累積殘留,
    // 進而影響其他測試檔對 queueSize 的相對計數斷言。
    // 因此這裡用 sentinel 前綴,清理時一併刪除,並在 dispatcher 端視為「沒有 target id」。
    const { rows } = await pool.query(
      `INSERT INTO social_publish_jobs
         (platform, target_account_id, media_url, caption, status)
       VALUES ('facebook', $1, $2, '沒有目標帳號', 'approved')
       RETURNING id`,
      [`${TAG}EMPTY_TARGET`, 'https://cdn.example/reel.mp4']
    );
    const id = rows[0].id as number;

    // 把 target 清成空字串 → 這正是本 case 要測的情況。
    // ⚠️ 空字串沒辦法用 targetPrefix 過濾（LIKE 抓不到）→ 必須用 onlyIds。
    await pool.query(
      `UPDATE social_publish_jobs SET target_account_id = '' WHERE id = $1`,
      [id]
    );

    // ⭐ 2026-12-26：改用 onlyIds 白名單取代「全域取件」。
    //
    // ⚠️ 原本這裡「不給 targetPrefix」→ 全域取件 → 會撈走
    //    **正式站已核准排程的貼文**（例如 #1253 / #3031~#3033）→
    //    那是隱性地雷：測試會把正式排程的貼文標成 publishing / needs_review。
    //
    //    → 現在只鎖定自己那一筆 id，零風險。
    //
    //    同時**暫時清掉 Facebook 的目標帳號環境變數**，
    //    讓 dispatcher 的 fallback（target-account.ts）也回 null
    //    → accountId 為空 → 走「缺少 target id」分支 → needs_review。
    const savedPageId = process.env.META_PAGE_ID;
    const savedFbPageId = process.env.FB_PAGE_ID;
    delete process.env.META_PAGE_ID;
    delete process.env.FB_PAGE_ID;

    let summary;
    try {
      summary = await dispatchPublishes({
        tokens: { facebook: FAKE_TOKEN },
        onlyIds: [id],
      });
    } finally {
      if (savedPageId !== undefined) process.env.META_PAGE_ID = savedPageId;
      if (savedFbPageId !== undefined) process.env.FB_PAGE_ID = savedFbPageId;
    }

    expect(fbMock).not.toHaveBeenCalled();
    expect(summary.needsReview).toBe(1);
    expect(summary.results[0].error).toContain('target id');

    const after = await getJob(id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('target id');
  });

  it('8. IG 的 job 缺 media_url → needs_review', async () => {
    const job = await draft({
      platform: 'instagram',
      mediaPath: null,
      mediaUrl: null,
    });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { instagram: FAKE_TOKEN }, targetPrefix: TAG });

    expect(igMock).not.toHaveBeenCalled();
    expect(summary.needsReview).toBe(1);
    expect(summary.results[0].error).toContain('公開媒體 URL');

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
  });

  it('9. 單筆丟例外不影響其他筆', async () => {
    fbMock.mockImplementation(async (input: any) => {
      if (String(input.caption).includes('BOOM')) {
        throw new Error('publisher 內部爆掉');
      }
      return {
        ok: true,
        contentId: 'fb_content_ok',
        permalink: 'https://fb.example/reel/ok',
        error: null,
        retryable: false,
        stages: [],
      };
    });

    const bad = await draft({
      mediaUrl: 'https://cdn.example/bad.mp4',
      caption: 'BOOM 會炸',
    });
    const good = await draft({
      mediaUrl: 'https://cdn.example/good.mp4',
      caption: '正常貼文',
    });
    await approve(bad.id);
    await approve(good.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.claimed).toBe(2);
    expect(summary.published).toBe(1);
    expect(summary.failed).toBe(1);

    // 壞的那筆 → needs_review(未預期錯誤不可重試)
    const badAfter = await getJob(bad.id);
    expect(badAfter!.status).toBe('needs_review');
    expect(badAfter!.last_error).toContain('publisher 內部爆掉');

    // 好的那筆 → 照常發布
    const goodAfter = await getJob(good.id);
    expect(goodAfter!.status).toBe('published');
    expect(goodAfter!.content_id).toBe('fb_content_ok');
  });

  it('10. platforms 參數只跑指定平台,其他平台放回佇列', async () => {
    const fb = await draft({
      platform: 'facebook',
      mediaUrl: 'https://cdn.example/fb.mp4',
    });
    const ig = await draft({
      platform: 'instagram',
      mediaUrl: 'https://cdn.example/ig.mp4',
    });
    await approve(fb.id);
    await approve(ig.id);

    const summary = await dispatchPublishes({
      platforms: ['facebook'],
      tokens: { facebook: FAKE_TOKEN, instagram: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(fbMock).toHaveBeenCalledTimes(1);
    expect(igMock).not.toHaveBeenCalled();
    expect(summary.claimed).toBe(1);
    expect(summary.published).toBe(1);

    // IG 那一筆要回到 approved(不能卡在 publishing 變成失聯工作)
    const igAfter = await getJob(ig.id);
    expect(igAfter!.status).toBe('approved');

    const fbAfter = await getJob(fb.id);
    expect(fbAfter!.status).toBe('published');
  });

  it('11. limit 參數生效,一次只處理指定的筆數', async () => {
    const jobs = [];
    for (let i = 0; i < 3; i++) {
      const j = await draft({
        mediaUrl: `https://cdn.example/${i}.mp4`,
        caption: `貼文 ${i}`,
      });
      jobs.push(j);
      await approve(j.id);
    }

    const summary = await dispatchPublishes({
      limit: 1,
      tokens: { facebook: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(summary.claimed).toBe(1);
    expect(summary.published).toBe(1);
    expect(fbMock).toHaveBeenCalledTimes(1);

    // 沒被取到的仍在 approved
    const pending = await Promise.all(jobs.map((j) => getJob(j.id)));
    expect(pending.filter((p) => p!.status === 'approved')).toHaveLength(2);
  });

  it('12. FB 的 job 缺媒體且沒有文字 → needs_review', async () => {
    // ⚠️ 2026-12-26：這條斷言改寫過。
    //    原本是「缺 media_path 與 media_url → needs_review」，
    //    但 FB 圖文貼文（/feed）**純文字是合法的** → 有 caption 就該放行。
    //    → 現在改成「缺媒體 **且** 沒文字」才擋。
    //    （純文字會發 → 由 19b 那條測試負責驗證）
    const job = await draft({ mediaPath: null, mediaUrl: null, caption: '   ' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(fbMock).not.toHaveBeenCalled();
    expect(fbFeedMock).not.toHaveBeenCalled();
    expect(summary.needsReview).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('媒體來源');
  });

  it('13. 影片規格 fatal → needs_review(素材問題不可重試)', async () => {
    // media_path 指到不存在的檔案 → probeVideo 回 fatal
    const job = await draft({
      mediaPath: '/tmp/definitely-not-here-12345.mp4',
      mediaUrl: 'https://cdn.example/reel.mp4',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(fbMock).not.toHaveBeenCalled();
    expect(summary.needsReview).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('影片規格');
  });

  it('14. Threads 缺 media_url 但有 caption → 純文字貼文可以發(2026-12-25 修正)', async () => {
    // ⚠️ 舊版斷言是「缺 media_url → needs_review」。
    //    2026-12-25 修正：Threads 純文字貼文(TEXT)不需要媒體，
    //    這條舊斷言會讓真正的純文字貼文永遠發不出去。
    const job = await draft({
      platform: 'threads',
      mediaUrl: null,
      caption: '純文字貼文,沒有媒體',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { threads: FAKE_TOKEN }, targetPrefix: TAG });

    expect(thMock).toHaveBeenCalledTimes(1);
    expect(thMock.mock.calls[0][0].mediaType).toBe('TEXT');
    expect(thMock.mock.calls[0][0].text).toBe('純文字貼文,沒有媒體');
    expect(summary.published).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
  });

  it('14a. Threads media_url 與 caption 都空 → needs_review', async () => {
    const job = await draft({ platform: 'threads', mediaUrl: null, caption: '   ' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { threads: FAKE_TOKEN }, targetPrefix: TAG });

    expect(thMock).not.toHaveBeenCalled();
    expect(summary.needsReview).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('缺少內容');
  });

  it('14b. Threads 有 media_url → 以 VIDEO 發布', async () => {
    const job = await draft({
      platform: 'threads',
      mediaUrl: 'https://cdn.example/th.mp4',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { threads: FAKE_TOKEN }, targetPrefix: TAG });

    expect(thMock).toHaveBeenCalledTimes(1);
    expect(thMock.mock.calls[0][0].mediaType).toBe('VIDEO');
    expect(thMock.mock.calls[0][0].videoUrl).toBe('https://cdn.example/th.mp4');
    expect(summary.published).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
  });

  it('14c. Threads 圖片網址 → 以 IMAGE 發布', async () => {
    const job = await draft({
      platform: 'threads',
      mediaUrl: 'https://cdn.example/th.jpg',
      caption: '配圖貼文',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { threads: FAKE_TOKEN }, targetPrefix: TAG });

    expect(thMock).toHaveBeenCalledTimes(1);
    expect(thMock.mock.calls[0][0].mediaType).toBe('IMAGE');
    expect(thMock.mock.calls[0][0].imageUrl).toBe('https://cdn.example/th.jpg');
    expect(summary.published).toBe(1);
  });

  it('15. resolveToken 優先使用注入值,再看環境變數,都沒有回 null', () => {
    expect(resolveToken('facebook', { facebook: FAKE_TOKEN })).toBe(FAKE_TOKEN);

    // 注入值優先於環境變數
    process.env.META_PAGE_TOKEN = 'ENV_PAGE_TOKEN';
    expect(resolveToken('facebook', { facebook: FAKE_TOKEN })).toBe(FAKE_TOKEN);
    expect(resolveToken('facebook')).toBe('ENV_PAGE_TOKEN');

    // ⚠️ 2026-12-26 修正過時斷言：
    //   IG 的 token 是 SYSTEM_USER 型（scope 只有 instagram_*），
    //   拿 FB_PAGE_ACCESS_TOKEN 當 IG token 會讓 pages_manage_posts 失效
    //   —— 而且會悄悄覆蓋掉 FB 的 token。
    //   → IG 的 fallback 鏈**只有** META_IG_TOKEN，不接受 FB token。
    //   （這條是刻意的安全設計，不是回歸。）
    expect(resolveToken('instagram')).toBeNull();

    // Threads 有 THREADS_ACCESS_TOKEN 這個 fallback（credential-store 寫入的名稱）
    process.env.FB_PAGE_ACCESS_TOKEN = 'ENV_FB_TOKEN';
    expect(resolveToken('threads')).toBe('ENV_FB_TOKEN');
    expect(resolveToken('instagram')).toBeNull(); // ← IG 仍然不 fallback

    // META_IG_TOKEN 有值時 IG 才拿得到
    process.env.META_IG_TOKEN = 'ENV_IG_TOKEN';
    expect(resolveToken('instagram')).toBe('ENV_IG_TOKEN');

    delete process.env.META_PAGE_TOKEN;
    delete process.env.FB_PAGE_ACCESS_TOKEN;
    delete process.env.META_IG_TOKEN;

    expect(resolveToken('facebook')).toBeNull();
    expect(resolveToken('threads')).toBeNull();
  });

  it('15b. Threads token 的 fallback 鏈包含 THREADS_ACCESS_TOKEN（credential-store 寫入的名稱）', () => {
    // ⚠️ 這是 2026-12-25 修的 bug：credential-store 寫 THREADS_ACCESS_TOKEN，
    //    但 dispatcher 原本只認 META_THREADS_TOKEN → 名稱對不上，token 讀不到。
    process.env.THREADS_ACCESS_TOKEN = 'ENV_THREADS_ACCESS_TOKEN';
    expect(resolveToken('threads')).toBe('ENV_THREADS_ACCESS_TOKEN');

    // 優先序：META_THREADS_TOKEN > THREADS_ACCESS_TOKEN > FB_PAGE_ACCESS_TOKEN
    process.env.META_THREADS_TOKEN = 'ENV_META_THREADS_TOKEN';
    expect(resolveToken('threads')).toBe('ENV_META_THREADS_TOKEN');

    delete process.env.META_THREADS_TOKEN;
    process.env.FB_PAGE_ACCESS_TOKEN = 'ENV_FB_TOKEN';
    expect(resolveToken('threads')).toBe('ENV_THREADS_ACCESS_TOKEN');

    delete process.env.THREADS_ACCESS_TOKEN;
    expect(resolveToken('threads')).toBe('ENV_FB_TOKEN');

    delete process.env.FB_PAGE_ACCESS_TOKEN;
    expect(resolveToken('threads')).toBeNull();
  });

  it('15c. 佔位 target id（PENDING_OAUTH 等）→ needs_review，不會拿去打 API', async () => {
    // ⚠️ 2026-12-25 新增的防護。OAuth 還沒打通時，草稿的 target 是佔位字串。
    //    若不擋，dispatcher 會拿假 id 去打 API 並消耗 attempts。
    const thMock = vi.mocked(publishThreadsPost);
    const job = await draft({
      platform: 'threads',
      targetAccountId: 'PENDING_OAUTH',
      caption: '測試佔位 target',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({
      tokens: { threads: FAKE_TOKEN },
      onlyIds: [job.id],
    });

    expect(summary.published).toBe(0);
    expect(summary.needsReview).toBe(1);
    // 絕對不該發出任何 API 請求
    expect(thMock).not.toHaveBeenCalled();

    const after = await getJob(job.id);
    expect(after!.status).toBe('needs_review');
    expect(after!.last_error).toContain('target id 尚未就緒');
  });

  it('16. getTargetAccountId 讀環境變數,沒有就回 null', () => {
    expect(getTargetAccountId('facebook')).toBeNull();

    process.env.META_PAGE_ID = 'PAGE_123';
    process.env.IG_ACCOUNT_ID = 'IG_456';
    expect(getTargetAccountId('facebook')).toBe('PAGE_123');
    expect(getTargetAccountId('instagram')).toBe('IG_456');
    expect(getTargetAccountId('threads')).toBeNull();

    delete process.env.META_PAGE_ID;
    delete process.env.IG_ACCOUNT_ID;
  });

  it('17. job 自帶的 target_account_id 優先於環境變數', async () => {
    process.env.META_PAGE_ID = 'ENV_PAGE_ID';

    const job = await draft({
      mediaUrl: 'https://cdn.example/reel.mp4',
      targetAccountId: `${TAG}JOB_PAGE_ID`,
    });
    await approve(job.id);

    await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(fbMock.mock.calls[0][0].pageId).toBe(`${TAG}JOB_PAGE_ID`);
    delete process.env.META_PAGE_ID;
  });

  it('18. dispatch 結果摘要欄位正確', async () => {
    const job = await draft({ mediaUrl: 'https://cdn.example/reel.mp4' });
    await approve(job.id);

    const summary = await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(summary.claimed).toBe(1);
    expect(summary.published).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.needsReview).toBe(0);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0]).toMatchObject({
      id: job.id,
      platform: 'facebook',
      ok: true,
      contentId: 'fb_content_1',
      error: null,
    });
  });

  // ─────────────────────────────────────────────────────────────
  // ⭐ 2026-12-26：FB / IG / Threads 各自的「圖文 vs 影片 vs 輪播」分流
  // ─────────────────────────────────────────────────────────────

  it('19. FB 有影片網址 → 走 Reel，不走圖文', async () => {
    const job = await draft({ mediaUrl: 'https://cdn.example/a.mp4' });
    await approve(job.id);

    await dispatchPublishes({ tokens: { facebook: FAKE_TOKEN }, targetPrefix: TAG });

    expect(fbMock).toHaveBeenCalledTimes(1);
    expect(fbFeedMock).not.toHaveBeenCalled();
  });

  it('19a. FB 沒有影片但有圖 → 走圖文 /feed', async () => {
    const job = await draft({
      mediaUrl: null,
      mediaUrls: ['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg'],
      caption: '產品圖文',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({
      tokens: { facebook: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(fbFeedMock).toHaveBeenCalledTimes(1);
    expect(fbMock).not.toHaveBeenCalled();
    expect(fbFeedMock.mock.calls[0][0].imageUrls).toEqual([
      'https://cdn.example/a.jpg',
      'https://cdn.example/b.jpg',
    ]);
    expect(summary.published).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
    expect(after!.content_id).toBe('fb_feed_1');
  });

  it('19b. FB 純文字（無媒體）→ 走圖文 /feed（純文字是合法的）', async () => {
    const job = await draft({ mediaUrl: null, mediaPath: null, caption: '純文字貼文' });
    await approve(job.id);

    const summary = await dispatchPublishes({
      tokens: { facebook: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(fbFeedMock).toHaveBeenCalledTimes(1);
    expect(summary.published).toBe(1);
  });

  it('20. IG 有影片網址 → 走 Reel，不走圖文', async () => {
    const job = await draft({
      platform: 'instagram',
      mediaUrl: 'https://cdn.example/ig.mp4',
    });
    await approve(job.id);

    await dispatchPublishes({ tokens: { instagram: FAKE_TOKEN }, targetPrefix: TAG });

    expect(igMock).toHaveBeenCalledTimes(1);
    expect(igFeedMock).not.toHaveBeenCalled();
  });

  it('20a. IG 圖片 → 走圖文路徑', async () => {
    const job = await draft({
      platform: 'instagram',
      mediaUrl: 'https://cdn.example/ig.jpg',
      caption: 'IG 產品圖',
    });
    await approve(job.id);

    const summary = await dispatchPublishes({
      tokens: { instagram: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(igFeedMock).toHaveBeenCalledTimes(1);
    expect(igMock).not.toHaveBeenCalled();
    expect(igFeedMock.mock.calls[0][0].imageUrls).toEqual(['https://cdn.example/ig.jpg']);
    expect(summary.published).toBe(1);

    const after = await getJob(job.id);
    expect(after!.status).toBe('published');
    expect(after!.content_id).toBe('ig_feed_1');
  });

  it('20b. IG 多張圖 → 走圖文路徑（publisher 端會自動判斷輪播）', async () => {
    const job = await draft({
      platform: 'instagram',
      mediaUrl: null,
      mediaUrls: ['https://cdn.example/i1.jpg', 'https://cdn.example/i2.jpg'],
    });
    await approve(job.id);

    await dispatchPublishes({ tokens: { instagram: FAKE_TOKEN }, targetPrefix: TAG });

    expect(igFeedMock).toHaveBeenCalledTimes(1);
    expect(igFeedMock.mock.calls[0][0].imageUrls).toHaveLength(2);
  });

  it('21. Threads 多張圖 → 走輪播', async () => {
    const job = await draft({
      platform: 'threads',
      mediaUrl: null,
      mediaUrls: ['https://cdn.example/t1.jpg', 'https://cdn.example/t2.jpg'],
    });
    await approve(job.id);

    const summary = await dispatchPublishes({
      tokens: { threads: FAKE_TOKEN },
      targetPrefix: TAG,
    });

    expect(thCarouselMock).toHaveBeenCalledTimes(1);
    expect(thMock).not.toHaveBeenCalled();
    expect(summary.published).toBe(1);
  });
});
