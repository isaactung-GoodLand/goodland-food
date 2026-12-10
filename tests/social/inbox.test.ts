/**
 * 社群客服收件箱測試
 *
 * - Graph API 全部 mock（vi.mock），絕對不會真的呼叫 Meta。
 * - DB 用真實 Neon dev branch，照 tests/social/queue.test.ts 的寫法：
 *   advisory lock 互斥 + 結束後清理自己建立的資料。
 *
 * 覆蓋重點（特別是核心安全性質）：
 * **未經人工核准（status != 'approved'）的訊息絕對不會被送出。**
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { pool } from '@/lib/db';

// ─────────────────────────────────────────────────────────────
// Graph API mock
// ─────────────────────────────────────────────────────────────

type GraphCall = { path: string; token: string; body?: any; params?: any };

const graphCalls: GraphCall[] = [];

/** 讓 graphFetch 丟出指定錯誤的旗標 */
let graphShouldThrow: Error | null = null;

vi.mock('@/lib/social/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/social/graph')>();
  return {
    ...actual,
    graphFetch: vi.fn(
      async (path: string, token: string, opts?: any) => {
        graphCalls.push({
          path,
          token,
          body: opts?.body,
          params: opts?.params,
        });
        if (graphShouldThrow) throw graphShouldThrow;
        return { data: {}, raw: '{}' };
      }
    ),
  };
});

const {
  approveReply,
  classifyIntent,
  ensureInboxTable,
  getInbox,
  inboxSize,
  listInbox,
  markFailed,
  markReplied,
  rejectReply,
  suggestReply,
  syncInbox,
} = await import('@/lib/social/inbox');

const { dispatchApprovedReplies, sendReply } = await import(
  '@/lib/social/inbox-dispatch'
);

const { GraphError } = await import('@/lib/social/graph');
const graphModule = await import('@/lib/social/graph');
const mockedGraphFetch = graphModule.graphFetch as unknown as ReturnType<
  typeof vi.fn
>;

// ─────────────────────────────────────────────────────────────
// 測試用假值
// ─────────────────────────────────────────────────────────────

const TAG = 'TEST_INBOX_';
const PAGE_ID = '104563131486817';
const PAGE_TOKEN = 'EAA_FAKE_TOKEN_FOR_UNIT_TEST_0123456789abcdef';

/** 造一個 mock 的 feed 回應（Graph API body 層級：{ data: [...] }） */
function makeFeed(comments: any[]) {
  return {
    data: [
      {
        id: `${TAG}post_1`,
        comments: { data: comments },
      },
    ],
  };
}

/** 造一個 mock 的 conversations 回應 */
function makeConversations(messages: any[]) {
  return {
    data: [
      {
        id: `${TAG}conv_1`,
        messages: { data: messages },
      },
    ],
  };
}

/** 依 path 決定回哪個 mock 資料 */
function installGraphMock(opts: {
  feed?: any;
  conversations?: any;
}): void {
  mockedGraphFetch.mockImplementation(
    async (path: string, token: string, o?: any) => {
      graphCalls.push({ path, token, body: o?.body, params: o?.params });
      if (graphShouldThrow) throw graphShouldThrow;
      if (path.includes('/feed')) {
        return { data: opts.feed ?? { data: [] }, raw: '{}' };
      }
      if (path.includes('/conversations')) {
        return { data: opts.conversations ?? { data: [] }, raw: '{}' };
      }
      return { data: {}, raw: '{}' };
    }
  );
}

// ─────────────────────────────────────────────────────────────
// DB 互斥鎖 + 清理
// ─────────────────────────────────────────────────────────────

const LOCK_KEY = 918_273_646;
let lockClient: any = null;

beforeAll(async () => {
  await ensureInboxTable();
  // 這張表是本功能專用、且位於 Neon dev branch。
  // 清空可確保 dispatchApprovedReplies 的全域取件不會拿到別人的殘留資料。
  await pool.query(`DELETE FROM social_inbox_messages`);
  lockClient = await pool.connect();
  await lockClient.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
});

afterAll(async () => {
  // 只刪掉自己建立的測試資料
  await pool.query(
    `DELETE FROM social_inbox_messages
      WHERE source_id LIKE $1 OR thread_id LIKE $1 OR body LIKE $1`,
    [`${TAG}%`]
  );
  if (lockClient) {
    await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    lockClient.release();
  }
  // ⚠️ 不要 pool.end() —— 同一個 process 可能還有其他 test file 在用這個 pool
});

beforeEach(() => {
  graphCalls.length = 0;
  graphShouldThrow = null;
});

// ─────────────────────────────────────────────────────────────
// 純函式測試（不需要 DB）
// ─────────────────────────────────────────────────────────────

describe('classifyIntent / suggestReply（純函式）', () => {
  it('1. classifyIntent 認得產品詢問 → inquiry', () => {
    expect(classifyIntent('請問你們有沒有烏龍茶奶茶？多少錢？')).toBe('inquiry');
    expect(classifyIntent('成分是什麼？')).toBe('inquiry');
    expect(classifyIntent('我想詢價')).toBe('inquiry');
  });

  it('2. classifyIntent 認得批發／通路／加盟 → wholesale', () => {
    expect(classifyIntent('我們是茶飲連鎖店，想問批發價與起訂量')).toBe('wholesale');
    expect(classifyIntent('想做代理，可以談經銷嗎')).toBe('wholesale');
    expect(classifyIntent('想了解加盟合作')).toBe('wholesale');
  });

  it('3. classifyIntent 認得客訴 → complaint', () => {
    expect(classifyIntent('收到的貨變質了 太失望 想要退貨')).toBe('complaint');
    expect(classifyIntent('東西難喝，品質不良，抱怨一下')).toBe('complaint');
  });

  it('4. classifyIntent 認得訂單／物流／付款 → support', () => {
    expect(classifyIntent('我的訂單到貨了嗎？可以查詢單號嗎')).toBe('support');
    expect(classifyIntent('運費怎麼算？可以貨到付款嗎')).toBe('support');
  });

  it('5. classifyIntent 認得廣告／抽獎 → spam', () => {
    expect(classifyIntent('加賴抽獎 免費領 https://spam.example.com/x')).toBe('spam');
    expect(classifyIntent('限時搶 點擊連結折扣碼')).toBe('spam');
  });

  it('6. classifyIntent 看不懂 → other（保守，交人工）', () => {
    expect(classifyIntent('哈囉')).toBe('other');
    expect(classifyIntent('👍')).toBe('other');
  });

  it('7. suggestReply 草稿含需要人工確認的事實佔位符', () => {
    const inquiry = suggestReply({ intent: 'inquiry', body: '多少錢？' });
    expect(inquiry).toContain('[請確認價格]');
    expect(inquiry).toContain('[請確認庫存]');
    expect(inquiry).toContain('[請確認產品品項]');

    const wholesale = suggestReply({ intent: 'wholesale', body: '批發' });
    expect(wholesale).toContain('[請確認價格]');
    expect(wholesale).toContain('[請確認交期]');

    const support = suggestReply({ intent: 'support', body: '訂單' });
    expect(support).toContain('[請確認交期]');
  });

  it('8. suggestReply 有稱呼與聯絡方式邀請，是草稿不是成品', () => {
    const draft = suggestReply({
      intent: 'inquiry',
      body: '多少錢？',
      authorName: '王小明',
    });
    expect(draft).toContain('王小明您好');
    expect(draft).toContain('電話或 Email');
    // 草稿裡一定要留佔位符，不該出現具體數字
    expect(draft).toMatch(/\[請確認/);
  });

  it('9. suggestReply 每種 intent 都產生非空草稿', () => {
    for (const intent of [
      'inquiry',
      'wholesale',
      'complaint',
      'support',
      'spam',
      'other',
    ] as const) {
      const d = suggestReply({ intent, body: '測試' });
      expect(d.length).toBeGreaterThan(0);
      expect(d).toContain('甘田');
    }
  });
});

// ─────────────────────────────────────────────────────────────
// DB + Graph mock 整合測試
// ─────────────────────────────────────────────────────────────

describe('syncInbox（mock Graph + 真實 Neon）', () => {
  it('10. syncInbox 抓取留言並寫入收件箱', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_1`,
          message: '請問烏龍茶奶茶多少錢？',
          from: { id: 'u_1', name: '陳客人' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });

    const res = await syncInbox({
      pageId: PAGE_ID,
      token: PAGE_TOKEN,
      lookbackDays: 30,
    });

    expect(res.comments).toBe(1);
    expect(res.created).toBe(1);

    const all = await listInbox(undefined, 500);
    const mine = all.find((m) => m.source_id === `${TAG}comment_1`);
    expect(mine).toBeDefined();
    expect(mine!.kind).toBe('post_comment');
    expect(mine!.thread_id).toBe(`${TAG}post_1`);
    expect(mine!.intent).toBe('inquiry');
    expect(mine!.status).toBe('drafted');
    expect(mine!.draft_reply).toContain('[請確認價格]');
    expect(mine!.author_name).toBe('陳客人');
  });

  it('11. syncInbox 冪等：跑兩次不會重複建立', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_idem`,
          message: '有沒有抹茶口味的？',
          from: { id: 'u_idem', name: '重複' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });

    const first = await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });
    expect(first.created).toBe(1);

    const second = await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });
    expect(second.created).toBe(0);

    const all = await listInbox(undefined, 500);
    const matches = all.filter((m) => m.source_id === `${TAG}comment_idem`);
    expect(matches).toHaveLength(1);
  });

  it('12. syncInbox 過濾粉專自己回的 DM', async () => {
    installGraphMock({
      feed: { data: [] },
      conversations: makeConversations([
        {
          id: `${TAG}msg_page`,
          message: '粉專自己回覆的訊息',
          from: { id: PAGE_ID, name: '甘田食品科技' },
          created_time: new Date().toISOString(),
        },
        {
          id: `${TAG}msg_user`,
          message: '請問有貨嗎？',
          from: { id: `${TAG}psid_1`, name: '客人' },
          created_time: new Date().toISOString(),
        },
      ]),
    });

    const res = await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });
    expect(res.dms).toBe(1);

    const all = await listInbox(undefined, 500);
    const mine = all.filter((m) => m.kind === 'messenger_dm');
    // source_id 是「這一則訊息」的 id → 每則訊息都是獨立案件
    expect(mine.map((m) => m.source_id)).toEqual([`${TAG}msg_user`]);
    // reply_target 才是 PSID（回覆時要當 recipient.id）
    expect(mine[0].reply_target).toBe(`${TAG}psid_1`);
    expect(mine[0].thread_id).toBe(`${TAG}conv_1`);
  });

  it('13. syncInbox 拿不到 token 會丟明確錯誤', async () => {
    const prevToken = process.env.FB_PAGE_ACCESS_TOKEN;
    const prevMeta = process.env.META_PAGE_TOKEN;
    delete process.env.FB_PAGE_ACCESS_TOKEN;
    delete process.env.META_PAGE_TOKEN;
    try {
      await expect(
        syncInbox({ pageId: PAGE_ID, token: '   ' })
      ).rejects.toThrow(/token/i);
    } finally {
      if (prevToken !== undefined) process.env.FB_PAGE_ACCESS_TOKEN = prevToken;
      if (prevMeta !== undefined) process.env.META_PAGE_TOKEN = prevMeta;
    }
  });
});

describe('收件箱狀態機（真實 Neon）', () => {
  it('14. listInbox 依 status 過濾', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_filter`,
          message: '想問價格',
          from: { id: 'u_f', name: '過濾' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const drafted = await listInbox('drafted', 500);
    expect(drafted.map((m) => m.source_id)).toContain(`${TAG}comment_filter`);

    const approved = await listInbox('approved', 500);
    expect(approved.map((m) => m.source_id)).not.toContain(
      `${TAG}comment_filter`
    );

    const replied = await listInbox('replied', 500);
    expect(replied.map((m) => m.source_id)).not.toContain(
      `${TAG}comment_filter`
    );
  });

  it('15. approveReply 設定 draft / status', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_appr`,
          message: '批發價多少',
          from: { id: 'u_a', name: '批發客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_appr`)!;
    expect(msg.status).toBe('drafted');

    const approved = await approveReply(msg.id, '人工改過的回覆內容');
    expect(approved.status).toBe('approved');
    expect(approved.draft_reply).toBe('人工改過的回覆內容');
    expect(approved.sent_reply).toBeNull();

    const after = await getInbox(msg.id);
    expect(after!.status).toBe('approved');
  });

  it('16. approveReply 不帶 reply 時用 draft_reply', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_draft`,
          message: '怎麼訂購？',
          from: { id: 'u_d', name: '訂購客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_draft`)!;
    const originalDraft = msg.draft_reply!;
    expect(originalDraft.length).toBeGreaterThan(0);

    const approved = await approveReply(msg.id);
    expect(approved.status).toBe('approved');
    expect(approved.draft_reply).toBe(originalDraft);
  });

  it('17. rejectReply 設定 status=rejected 並記錄理由', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_rej`,
          message: '退款',
          from: { id: 'u_r', name: '退款客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_rej`)!;

    const rejected = await rejectReply(msg.id, '語氣不對，重新擬');
    expect(rejected.status).toBe('rejected');
    expect(rejected.last_error).toBe('語氣不對，重新擬');
  });

  it('18. markReplied / markFailed 更新狀態', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_mark`,
          message: '物流查詢',
          from: { id: 'u_m', name: '查詢客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_mark`)!;

    await markFailed(msg.id, '測試錯誤');
    let after = await getInbox(msg.id);
    expect(after!.status).toBe('failed');
    expect(after!.last_error).toBe('測試錯誤');

    await markReplied(msg.id, '已送出的回覆');
    after = await getInbox(msg.id);
    expect(after!.status).toBe('replied');
    expect(after!.sent_reply).toBe('已送出的回覆');
    expect(after!.last_error).toBeNull();
  });

  it('19. inboxSize 依 status 統計', async () => {
    const before = await inboxSize('rejected');
    const all = await listInbox(undefined, 500);
    const candidate = all.find(
      (m) => m.source_id === `${TAG}comment_rej` && m.status !== 'rejected'
    );
    if (candidate) {
      await rejectReply(candidate.id, '再退一次');
      const after = await inboxSize('rejected');
      expect(after).toBeGreaterThanOrEqual(before);
    }
    const total = await inboxSize();
    expect(total).toBeGreaterThan(0);
  });
});

describe('dispatch（mock Graph）', () => {
  // dispatchApprovedReplies 是「全域取件 approved 的」，
  // 所以每個 case 開始前清空整張表，結果才會是確定性的。
  beforeEach(async () => {
    await pool.query(`DELETE FROM social_inbox_messages`);
  });

  it('20. ⚠️ 未核准的訊息不會被 dispatch（核心安全）', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_safe`,
          message: '未核准測試',
          from: { id: 'u_s', name: '安全' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_safe`)!;
    expect(msg.status).toBe('drafted');

    const res = await dispatchApprovedReplies({ token: PAGE_TOKEN, pageId: PAGE_ID, limit: 100 });
    expect(res.sent).toBe(0);
    expect(res.failed).toBe(0);

    // 沒有對這則留言送出任何 POST
    const posts = graphCalls.filter((c) => c.path.includes(`${TAG}comment_safe`));
    expect(posts).toHaveLength(0);

    const after = await getInbox(msg.id);
    expect(after!.status).toBe('drafted');
    expect(after!.sent_reply).toBeNull();
  });

  it('21. approveReply 後 dispatch 會呼叫 POST 留言 API（body 正確）', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_send`,
          message: '想詢問價格',
          from: { id: 'u_send', name: '送出客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_send`)!;
    await approveReply(msg.id, '您好，烏龍茶奶茶 [請確認價格]。');

    const res = await dispatchApprovedReplies({ token: PAGE_TOKEN, pageId: PAGE_ID, limit: 100 });
    expect(res.sent).toBe(1);
    expect(res.failed).toBe(0);

    const post = graphCalls.find((c) => c.path === `/${TAG}comment_send`);
    expect(post).toBeDefined();
    expect(post!.body).toEqual({ message: '您好，烏龍茶奶茶 [請確認價格]。' });

    const after = await getInbox(msg.id);
    expect(after!.status).toBe('replied');
    expect(after!.sent_reply).toContain('[請確認價格]');
  });

  it('22. DM 回覆用對 endpoint 與 body 格式', async () => {
    installGraphMock({
      feed: { data: [] },
      conversations: makeConversations([
        {
          id: `${TAG}msg_dm`,
          message: '請問還有貨嗎',
          from: { id: `${TAG}psid_dm`, name: 'DM客' },
          created_time: new Date().toISOString(),
        },
      ]),
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.reply_target === `${TAG}psid_dm`)!;
    expect(msg.kind).toBe('messenger_dm');
    expect(msg.source_id).toBe(`${TAG}msg_dm`);

    await approveReply(msg.id, '有的，[請確認庫存]。');

    const res = await dispatchApprovedReplies({ token: PAGE_TOKEN, pageId: PAGE_ID, limit: 100 });
    expect(res.sent).toBe(1);

    const post = graphCalls.find((c) => c.path === `/${PAGE_ID}/messages`);
    expect(post).toBeDefined();
    expect(post!.body).toEqual({
      recipient: { id: `${TAG}psid_dm` },
      message: { text: '有的，[請確認庫存]。' },
    });

    const after = await getInbox(msg.id);
    expect(after!.status).toBe('replied');
  });

  it('22b. ⚠️ 同一客戶的多則訊息是獨立案件（不會被覆蓋或忽略）', async () => {
    // 真實資料驗證（2026-12-10）：Yi-Chia Chen 傳了 11 則、Stanley Chan 8 則。
    // 舊設計用 PSID 當 source_id → UNIQUE 會讓同一客戶只留一筆，
    // 而且該筆一旦標為 replied，後續新訊息會被 ON CONFLICT 的 WHERE 擋掉
    // → 客人又問一次，系統卻當作沒事發生。
    installGraphMock({
      feed: { data: [] },
      conversations: makeConversations([
        {
          id: `${TAG}msg_a1`,
          message: '請問今天有貨嗎',
          from: { id: `${TAG}psid_multi`, name: '多訊息客' },
          created_time: new Date().toISOString(),
        },
        {
          id: `${TAG}msg_a2`,
          message: '可以請你們確認產品價格嗎？',
          from: { id: `${TAG}psid_multi`, name: '多訊息客' },
          created_time: new Date().toISOString(),
        },
        {
          id: `${TAG}msg_a3`,
          message: '明天可以領取嗎',
          from: { id: `${TAG}psid_multi`, name: '多訊息客' },
          created_time: new Date().toISOString(),
        },
      ]),
    });

    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const mine = all.filter(
      (m) => m.kind === 'messenger_dm' && m.reply_target === `${TAG}psid_multi`
    );

    // 三則訊息 → 三個獨立案件
    expect(mine.length).toBe(3);
    expect(new Set(mine.map((m) => m.source_id)).size).toBe(3);
    // 每筆都有獨立的 body（沒有被後來的訊息覆蓋）
    const bodies = mine.map((m) => m.body).sort();
    expect(bodies).toEqual([
      '可以請你們確認產品價格嗎？',
      '明天可以領取嗎',
      '請問今天有貨嗎',
    ]);

    // 其中一筆標為 replied 後，其他兩筆仍然待處理（不會被連帶忽略）
    await approveReply(mine[0].id, '回覆第一則');
    await markReplied(mine[0].id, '回覆第一則');

    const after = await listInbox(undefined, 500);
    const stillOpen = after.filter(
      (m) => m.kind === 'messenger_dm' && m.reply_target === `${TAG}psid_multi`
    );
    expect(stillOpen.length).toBe(3);
    const replied = await getInbox(mine[0].id);
    expect(replied!.status).toBe('replied');
    expect((await getInbox(mine[1].id))!.status).not.toBe('replied');
    expect((await getInbox(mine[2].id))!.status).not.toBe('replied');
  });

  it('23. 回覆失敗（code=10 時效）→ markFailed 且記錄錯誤', async () => {
    installGraphMock({
      feed: makeFeed([
        {
          id: `${TAG}comment_err`,
          message: '你好嗎',
          from: { id: 'u_e', name: '錯誤客' },
          created_time: new Date().toISOString(),
        },
      ]),
      conversations: { data: [] },
    });
    await syncInbox({ pageId: PAGE_ID, token: PAGE_TOKEN });

    const all = await listInbox(undefined, 500);
    const msg = all.find((m) => m.source_id === `${TAG}comment_err`)!;
    await approveReply(msg.id, '您好！');

    graphShouldThrow = new GraphError(
      '這則訊息傳送的時間不在允許期間內',
      10,
      null,
      'permission',
      false,
      null
    );

    const res = await dispatchApprovedReplies({ token: PAGE_TOKEN, pageId: PAGE_ID, limit: 100 });
    expect(res.sent).toBe(0);
    expect(res.failed).toBe(1);

    const after = await getInbox(msg.id);
    expect(after!.status).toBe('failed');
    expect(after!.last_error).toContain('不在允許期間內');
    expect(after!.last_error).toContain('code=10');
    expect(after!.sent_reply).toBeNull();
  });

  it('24. sendReply 直接呼叫回覆留言端點', async () => {
    installGraphMock({ feed: { data: [] }, conversations: { data: [] } });

    const res = await sendReply({
      kind: 'post_comment',
      threadId: `${TAG}post_x`,
      sourceId: `${TAG}comment_direct`,
      reply: '直接測試回覆',
      token: PAGE_TOKEN,
    });

    expect(res.ok).toBe(true);
    expect(res.error).toBeNull();

    const post = graphCalls.find(
      (c) => c.path === `/${TAG}comment_direct`
    );
    expect(post).toBeDefined();
    expect(post!.body).toEqual({ message: '直接測試回覆' });
  });

  it('25. token 不出現在錯誤訊息', async () => {
    installGraphMock({ feed: { data: [] }, conversations: { data: [] } });

    const leakyToken = 'EAA_LEAKY_TOKEN_VALUE_ABCDEFGHIJKLMNOP';
    graphShouldThrow = new Error(
      `送出失敗：token=${leakyToken} 請確認權限`
    );

    const res = await sendReply({
      kind: 'post_comment',
      threadId: `${TAG}post_y`,
      sourceId: `${TAG}comment_leak`,
      reply: '測試',
      token: leakyToken,
    });

    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(leakyToken);
    expect(res.error).toContain('[REDACTED]');
  });
});
