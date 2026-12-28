/**
 * 🔴 2026-12-28：自回覆的**端到端**測試
 *
 * 為什麼需要這支測試（這是「規則對了但東西沒出來」的根因）
 * ------------------------------------------------------------
 * Isaac：「4 分鐘並沒有第一則回覆」
 *
 * 之前的 `reply-chain-new-rules.test.ts` 8 項測試**全部只測資料層**：
 *   回覆鏈有沒有建立 / 延遲對不對 / 核准會不會連帶核准
 * → 全過 → 但主貼發出去之後**平台上沒有任何自回覆**。
 *
 * → 缺的是「**主貼發布 → 回覆真的送出去了**」這條鏈。
 *
 * 本支測試覆蓋三個層次：
 *   ① 資料層：核准時會**自動補建**回覆鏈（沒有也保證有）
 *   ② 分流層：IG/FB 的回覆走**留言 API**，Threads 走 reply_to_id
 *   ③ 平台層：Threads 的回覆**真的帶著 reply_to_id** 送出去
 *
 * ⚠️ 對真實 Neon **測試庫**（gf_test）。claimDue 是全域取件，
 *    測試要用 targetPrefix 隔離（見 skill: goodland-test-db-isolation）。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '@/lib/db';
import {
  approveWithReplies,
  claimImmediateReplies,
  createDraft,
  ensurePublishTable,
  getJob,
  markPublished,
} from '@/lib/social/queue';
import { createReplyChain } from '@/lib/social/reply-chain';
import { callPublisher } from '@/lib/social/dispatcher';

// ── mock Graph / publisher ──
// ⚠️ 記錄每個 Graph 呼叫 → 驗證「回覆真的帶了 reply_to_id / 走了 /comments」
const graphCalls: Array<{ path: string; body?: Record<string, unknown> }> = [];

vi.mock('@/lib/social/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/social/graph')>();
  return {
    ...actual,
    graphFetch: vi.fn(async (path: string, token: string, opts: any = {}) => {
      graphCalls.push({ path, body: opts?.body });
      // 依端點回不同的假回應
      if (path.includes('/comments')) {
        return { data: { id: 'comment_123' }, raw: '{}' };
      }
      if (path.includes('/threads_publish')) {
        return { data: { id: 'published_media_1' }, raw: '{}' };
      }
      if (path.includes('/threads')) {
        return { data: { id: 'container_1' }, raw: '{}' };
      }
      if (path.includes('/media_publish')) {
        return { data: { id: 'ig_media_1' }, raw: '{}' };
      }
      if (path.includes('/feed')) {
        return { data: { id: 'fb_post_1' }, raw: '{}' };
      }
      return { data: { id: 'generic_1' }, raw: '{}' };
    }),
  };
});

vi.mock('@/lib/social/publish-threads', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/lib/social/publish-threads')
  >();
  return {
    ...actual,
    publishThreadsPost: vi.fn(async (input: any) => {
      graphCalls.push({
        path: 'threads_post',
        body: { reply_to_id: input.replyToId },
      });
      return {
        ok: true,
        contentId: 'published_media_1',
        permalink: null,
        error: null,
        retryable: false,
        stages: [],
      };
    }),
  };
});

vi.mock('@/lib/social/publish-threads-carousel', () => ({
  publishThreadsCarousel: vi.fn(async (input: any) => {
    graphCalls.push({ path: 'threads_carousel', body: { reply_to_id: input.replyToId } });
    return {
      ok: true,
      contentId: 'published_media_1',
      permalink: null,
      error: null,
      retryable: false,
      stages: [],
    };
  }),
}));

vi.mock('@/lib/social/publish-instagram-feed', () => ({
  publishInstagramFeed: vi.fn(async () => ({
    ok: true,
    contentId: 'ig_media_1',
    permalink: null,
    error: null,
    retryable: false,
    stages: [],
    kind: 'unknown',
  })),
}));

vi.mock('@/lib/social/publish-facebook-feed', () => ({
  publishFacebookFeed: vi.fn(async () => ({
    ok: true,
    contentId: 'fb_post_1',
    permalink: null,
    error: null,
    retryable: false,
    stages: [],
    kind: 'unknown',
  })),
}));

vi.mock('@/lib/social/verify-published-post', () => ({
  expectedMediaForJob: () => ({ type: 'TEXT_POST', count: 0 }),
  verifyPublishedPost: vi.fn(async () => ({
    ok: true,
    contentId: 'published_media_1',
    permalink: null,
    actualMediaType: 'TEXT_POST',
    actualMediaCount: 0,
    actualText: '',
    problems: [],
  })),
}));

const PREFIX = 'TEST_E2E_REPLY_';

describe('自回覆端到端（2026-12-28 事故對應的防 regressions）', () => {
  beforeAll(async () => {
    await ensurePublishTable();
  });

  afterAll(async () => {
    await pool.query(
      `DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`,
      [`${PREFIX}%`]
    );
  });

  async function clean() {
    await pool.query(
      `DELETE FROM social_publish_jobs WHERE target_account_id LIKE $1`,
      [`${PREFIX}%`]
    );
    graphCalls.length = 0;
  }

  // ─────────────────────────────────────────────────────────────
  // ① 資料層：核准時自動補建回覆鏈
  // ─────────────────────────────────────────────────────────────

  it('🔴 核准「沒有回覆鏈」的主貼 → 會自動補建兩則並連帶核准', async () => {
    await clean();

    // 模擬 12-26 那批草稿：有主貼、但沒有回覆鏈
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}noreply`,
      caption: '[TH] 主貼沒有回覆鏈',
    });

    // 確認一開始真的沒有
    const before = await pool.query(
      `SELECT count(*) FROM social_publish_jobs WHERE reply_to_job_id = $1`,
      [parent.id]
    );
    expect(Number(before.rows[0].count)).toBe(0);

    // 核准 → 應該自動補建
    const { replyIds } = await approveWithReplies(parent.id);

    expect(replyIds).toHaveLength(2);

    // 兩則都應該是 approved
    for (const id of replyIds) {
      const job = await getJob(id);
      expect(job!.status).toBe('approved');
      expect(job!.content_type).toBe('reply');
      expect(job!.media_url).toBeNull();
    }

    // 延遲：0 秒 + 900 秒
    const delays: Array<number | null> = [];
    for (const id of replyIds) {
      delays.push((await getJob(id))!.reply_after_seconds);
    }
    expect([...delays].sort()).toEqual([0, 900]);
  });

  it('🔴 已有回覆鏈的主貼 → 核准不會重複建立', async () => {
    await clean();
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}hasreply`,
      caption: '[TH] 已有回覆鏈',
    });
    const replies = await createReplyChain(parent.id, '已有回覆鏈', {
      platform: 'threads',
      target_account_id: `${PREFIX}hasreply`,
      media_url: null,
      media_path: null,
    });
    expect(replies).toHaveLength(2);

    const { replyIds } = await approveWithReplies(parent.id);
    expect(replyIds).toHaveLength(2);

    // 總數還是 2（沒有多出來）
    const after = await pool.query(
      `SELECT count(*) FROM social_publish_jobs WHERE reply_to_job_id = $1`,
      [parent.id]
    );
    expect(Number(after.rows[0].count)).toBe(2);
  });

  // ─────────────────────────────────────────────────────────────
  // ② 分流層：IG/FB 走留言 API
  // ─────────────────────────────────────────────────────────────

  it('🔴 IG 的自回覆 → 走 /{media-id}/comments（不是發貼文）', async () => {
    await clean();

    const parent = await createDraft({
      platform: 'instagram',
      target_account_id: `${PREFIX}ig`,
      caption: '[TH] IG 主貼',
    });
    const replies = await createReplyChain(parent.id, 'IG 主貼', {
      platform: 'instagram',
      target_account_id: `${PREFIX}ig`,
      media_url: null,
      media_path: null,
    });
    await approveWithReplies(parent.id);

    // 主貼發布成功 → 有 content_id
    // ⚠️ markPublished 有樂觀鎖：只在 status='publishing' 時才會寫入
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'publishing' WHERE id = $1`,
      [parent.id]
    );
    await markPublished(parent.id, 'ig_media_parent', null);

    // 取「立刻」那則回覆
    const claimed = await claimImmediateReplies(parent.id);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(replies[0].jobId);

    // 送出這則回覆
    const outcome = await callPublisher(claimed[0], 'ig_user_1', 'tok');

    expect(outcome.ok).toBe(true);
    // ⚠️ 必須是留言端點
    const commentCall = graphCalls.find((c) => c.path.includes('/comments'));
    expect(commentCall).toBeDefined();
    expect(commentCall!.path).toContain('ig_media_parent');
    expect(commentCall!.body?.message).toBeTruthy();
  });

  it('🔴 FB 的自回覆 → 走 /{post-id}/comments', async () => {
    await clean();

    const parent = await createDraft({
      platform: 'facebook',
      target_account_id: `${PREFIX}fb`,
      caption: '[TH] FB 主貼',
    });
    const replies = await createReplyChain(parent.id, 'FB 主貼', {
      platform: 'facebook',
      target_account_id: `${PREFIX}fb`,
      media_url: null,
      media_path: null,
    });
    await approveWithReplies(parent.id);
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'publishing' WHERE id = $1`,
      [parent.id]
    );
    await markPublished(parent.id, 'fb_post_parent', null);

    const claimed = await claimImmediateReplies(parent.id);
    expect(claimed).toHaveLength(1);

    const outcome = await callPublisher(claimed[0], 'fb_page_1', 'tok');

    expect(outcome.ok).toBe(true);
    const commentCall = graphCalls.find((c) => c.path.includes('/comments'));
    expect(commentCall).toBeDefined();
    expect(commentCall!.path).toContain('fb_post_parent');
  });

  // ─────────────────────────────────────────────────────────────
  // ③ 平台層：Threads 的回覆真的帶 reply_to_id
  // ─────────────────────────────────────────────────────────────

  it('🔴 Threads 純文字回覆 → 真的帶 reply_to_id 送出去', async () => {
    await clean();

    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}th`,
      caption: '[TH] Threads 主貼',
    });
    const replies = await createReplyChain(parent.id, 'Threads 主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}th`,
      media_url: null,
      media_path: null,
    });
    await approveWithReplies(parent.id);
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'publishing' WHERE id = $1`,
      [parent.id]
    );
    await markPublished(parent.id, 'th_media_parent', null);

    const claimed = await claimImmediateReplies(parent.id);
    expect(claimed).toHaveLength(1);

    const outcome = await callPublisher(claimed[0], 'th_user_1', 'tok');

    expect(outcome.ok).toBe(true);
    const post = graphCalls.find((c) => c.path === 'threads_post');
    expect(post).toBeDefined();
    // ⚠️ 核心：reply_to_id 必須帶上主貼的 content_id
    expect(post!.body?.reply_to_id).toBe('th_media_parent');
  });

  it('🔴 輪播主貼（多圖）的自回覆 → 走單則貼文路徑但仍帶 reply_to_id', async () => {
    await clean();

    // 主貼是多圖（輪播）、但**回覆本身是純文字**（回覆一律不帶媒體）
    const parent = await createDraft({
      platform: 'threads',
      target_account_id: `${PREFIX}thc`,
      caption: '[TH] Threads 輪播主貼',
      media_urls: ['https://example.test/a.jpg', 'https://example.test/b.jpg'],
    });
    const replies = await createReplyChain(parent.id, 'Threads 輪播主貼', {
      platform: 'threads',
      target_account_id: `${PREFIX}thc`,
      media_url: null,
      media_path: null,
    });
    await approveWithReplies(parent.id);
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'publishing' WHERE id = $1`,
      [parent.id]
    );
    await markPublished(parent.id, 'th_carousel_parent', null);

    const claimed = await claimImmediateReplies(parent.id);
    expect(claimed).toHaveLength(1);
    // ⚠️ 回覆是純文字 → 不走輪播
    expect(claimed[0].media_url).toBeNull();

    const outcome = await callPublisher(claimed[0], 'th_user_1', 'tok');

    expect(outcome.ok).toBe(true);
    // 回覆走單則貼文路徑，但**必須帶著主貼的 reply_to_id**
    const post = graphCalls.find((c) => c.path === 'threads_post');
    expect(post).toBeDefined();
    expect(post!.body?.reply_to_id).toBe('th_carousel_parent');
  });

  it('🔴 2026-12-28 regression：IG 的自回覆不能被「缺少公開媒體 URL」擋掉', async () => {
    // 實測事故（2026-12-28 21:2x）：#4730（IG 主貼）的兩則自回覆
    //   被 dispatcher 的「媒體來源」檢查擋掉 → needs_review
    //   → 訊息「缺少公開媒體 URL」→ 平台上 0 則自回覆。
    //
    //   根因：那段檢查在 callPublisher() **之前** → 走不到留言路徑。
    //   而自回覆是**純文字**（本來就沒有媒體）。
    //
    // ⚠️ 這個測試要跑**整條 dispatcher 流程**（不是只測 callPublisher）
    //    → 光測 publisher 層抓不到這個 bug。

    const { dispatchPublishes } = await import('@/lib/social/dispatcher');

    const parent = await createDraft({
      platform: 'instagram',
      target_account_id: `${PREFIX}igparent`,
      caption: '[TH] IG 主貼',
    });
    const replies = await createReplyChain(parent.id, 'IG 主貼', {
      platform: 'instagram',
      target_account_id: `${PREFIX}igparent`,
      media_url: null,
      media_path: null,
    });
    expect(replies).toHaveLength(2);

    const { replyIds } = await approveWithReplies(parent.id);
    expect(replyIds).toHaveLength(2);

    // 主貼發布成功 → 有 content_id 可留言
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'publishing' WHERE id = $1`,
      [parent.id]
    );
    await markPublished(parent.id, 'ig_media_parent', null);

    // ⚠️ **不要**先呼叫 claimImmediateReplies()
    //   → 那會把 status 設成 'publishing' → claimDue 就取不到了。
    //
    //   真實情況（#4730）：主貼**早就發布完**，回覆是之後才被核准的
    //   → 這時是 `claimDue` 依「主貼 published_at + delay <= NOW()」取走
    //     （實測：delay=0 且主貼已發布 → 立即到期）。
    //   → 這正是 dispatcher 會走到的路徑。

    // 走完整條 dispatcher 流程 → 必須發成功（不是 needs_review）
    const summary = await dispatchPublishes({
      platforms: ['instagram'],
      targetPrefix: `${PREFIX}`,
    });

    // 回覆是純文字（沒有媒體）→ 舊版會在「媒體來源」檢查被擋掉
    const replyJob = await getJob(replies[0].jobId);
    expect(replyJob!.media_url).toBeNull();

    const result = summary.results.find((r) => r.id === replies[0].jobId);
    expect(result, 'IG 自回覆不該被判失敗').toBeDefined();
    expect(result!.ok, `IG 自回覆失敗：${result!.error}`).toBe(true);

    // 而且要真的打到留言端點
    const commentCall = graphCalls.find((c) => c.path.includes('/comments'));
    expect(commentCall, '應該走 /comments 端點').toBeDefined();
    expect(commentCall!.path).toContain('ig_media_parent');
  });

  it('🔴 publishThreadsCarousel 本身要接受並帶上 reply_to_id', async () => {
    // 直接測 publisher 層：輪播容器要帶 reply_to_id
    // ⚠️ 這是 12-28 發現的 bug（輪播路徑原本完全沒有 reply_to_id）
    // ⚠️ 用 importActual → 繞過本檔對 carousel 的 mock（要測真的實作）
    const { publishThreadsCarousel } = await vi.importActual<
      typeof import('@/lib/social/publish-threads-carousel')
    >('@/lib/social/publish-threads-carousel');
    graphCalls.length = 0;

    const r = await publishThreadsCarousel({
      threadsUserId: 'th_user_1',
      token: 'tok',
      imageUrls: ['https://example.test/a.jpg', 'https://example.test/b.jpg'],
      text: '輪播文字',
      replyToId: 'parent_media_1',
      containerReadyTimeoutMs: 100,
      containerPollIntervalMs: 1,
    });

    expect(r.ok).toBe(true);
    const carouselCreate = graphCalls.find(
      (c) => c.path.includes('/threads') && c.body?.media_type === 'CAROUSEL'
    );
    expect(carouselCreate).toBeDefined();
    expect(carouselCreate!.body?.reply_to_id).toBe('parent_media_1');
  });
});
