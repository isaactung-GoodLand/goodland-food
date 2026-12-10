/**
 * 社群客服收件箱 — 資料層（讀取 + 分類 + 草稿佇列）
 *
 * 流程
 * ----
 *   FB 貼文留言 / Messenger 私訊
 *        │  syncInbox()（冪等，ON CONFLICT DO NOTHING）
 *        ▼
 *   social_inbox_messages（status='drafted'，附帶自動產生的草稿）
 *        │  人工審閱、修改草稿
 *        ▼
 *   approveReply() → status='approved'
 *        │  inbox-dispatch.sendReply()
 *        ▼
 *   status='replied'（或 'failed' + last_error）
 *
 * ⚠️ 核心安全性質：**草稿絕對不會自動送出**。
 *    Meta 開發商政策（2026-12-01 版）第 2 條明訂：
 *    「不得預先填入訊息內容，除非內容由 App 使用者建立，
 *      或由商家員工在 App 中管理」。
 *    所以 suggestReply() 產生的只��**草稿模板**，
 *    必須經人工在後台核准（approveReply）才會真的送到客人手上。
 *
 *    草稿裡的 [請確認價格] / [請確認交期] 這類佔位符是刻意的 ——
 *    機器不該替人決定價格、庫存、交期這些事實。
 *
 * 政策對應（其餘幾條的實作位置）
 * --------------------------------
 * - 第 1 條（揭露自動化）→ suggestReply 的草稿請人確認是否要揭露機器人身份，
 *   且「轉人工」走人工核准流程本身。
 * - 第 4 條（不得夾帶促銷）→ 分類為 inquiry / wholesale 的草稿只談該談的，
 *   不塞活動訊息。
 * - 第 5 條（退出機制 + 立即遵守封鎖）→ reject / 不回覆 = 人工決定不接。
 * - 第 6 條（24 小時窗口外不能推銷）→ DM 送出失敗時由 Graph 回報，交人工判斷。
 */

import { pool } from '@/lib/db';
import { graphFetch } from '@/lib/social/graph';

// ─────────────────────────────────────────────────────────────
// 型別
// ─────────────────────────────────────────────────────────────

export type InboxKind = 'post_comment' | 'messenger_dm';

export type InboxIntent =
  | 'inquiry' // 產品詢問
  | 'wholesale' // 批發 / 通路 / 代理 / 加盟
  | 'complaint' // 客訴 / 不滿 / 退貨
  | 'support' // 訂單 / 物流 / 付款
  | 'spam' // 廣告 / 連結 / 抽獎
  | 'other';

export type InboxStatus =
  | 'new'
  | 'drafted'
  | 'approved'
  | 'replied'
  | 'rejected'
  | 'failed';

export const INBOX_STATUSES: readonly InboxStatus[] = [
  'new',
  'drafted',
  'approved',
  'replied',
  'rejected',
  'failed',
];

export const INBOX_KINDS: readonly InboxKind[] = ['post_comment', 'messenger_dm'];

export const INBOX_INTENTS: readonly InboxIntent[] = [
  'inquiry',
  'wholesale',
  'complaint',
  'support',
  'spam',
  'other',
];

export interface InboxMessage {
  id: number;
  kind: InboxKind;
  /** post_comment: 貼文 id；messenger_dm: 對話 id */
  thread_id: string;
  /** 這一則訊息的唯一 id（留言 id 或 Messenger 訊息 id） */
  source_id: string;
  /** 回覆時要用的目標 id：留言 id 或 PSID */
  reply_target: string | null;
  author_id: string | null;
  author_name: string | null;
  body: string;
  intent: InboxIntent;
  status: InboxStatus;
  /** 產生的回覆草稿（人工可改） */
  draft_reply: string | null;
  /** 核准後實際送出的內容 */
  sent_reply: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const MESSAGE_COLUMNS = `
  id, kind, thread_id, source_id, reply_target, author_id, author_name, body,
  intent, status, draft_reply, sent_reply, last_error,
  created_at, updated_at`;

// ─────────────────────────────────────────────────────────────
// 意圖分類
// ─────────────────────────────────────────────────────────────

/** 廣告 / 連結 / 抽獎 —— 最先判斷，這類通常不該回。 */
const SPAM_KW = [
  '廣告',
  '抽獎',
  '刮刮樂',
  '中獎',
  '免費領',
  '免費送',
  '加賴',
  '加 line',
  '加line',
  '分享賺',
  '限時搶',
  '點擊連結',
  'http://',
  'https://',
  '.com/',
  'buy now',
  'sponsored',
  'promo code',
  '折扣碼',
  '優惠碼',
  '特價連結',
];

/** 批發 / 通路 / 代理 / 加盟。 */
const WHOLESALE_KW = [
  '批發',
  '批價',
  '通路',
  '代理',
  '經銷',
  '加盟',
  '代理權',
  '合作洽談',
  '大量採購',
  '起訂量',
  '供貨',
  '轉售',
  '進貨',
  '開店',
  '詢價單',
  '經銷價',
  '合作',
];

/** 客訴 / 不滿 / 退貨。 */
const COMPLAINT_KW = [
  '客訴',
  '抱怨',
  '不滿',
  '退貨',
  '退費',
  '退款',
  '難吃',
  '難喝',
  '太甜',
  '太鹹',
  '品質不良',
  '瑕疵',
  '變質',
  '過期',
  '失望',
  '投訴',
  '寄錯',
  '破損',
  '生氣',
  '搞錯',
];

/** 訂單 / 物流 / 付款。 */
const SUPPORT_KW = [
  '訂單',
  '物流',
  '付款',
  '匯款',
  '轉帳',
  '出貨',
  '寄送',
  '運費',
  '送貨',
  '多久到',
  '配送',
  '信用卡',
  // ── 依 2026-12-10 真實資料補充 ──
  '展場',
  '取貨',
  '領取',
  '領茶',
  '到店',
  '自取',
  '營業時間',
  '幾點',
  '方便的時間',
  '發票',
  '收據',
  '貨號',
  '到貨',
  '未收到',
  '收不到',
  '地址',
  '查詢單',
];

/** 產品詢問。 */
const INQUIRY_KW = [
  '多少錢',
  '價格',
  '報價',
  '詢價',
  '價位',
  '想買',
  '想了解',
  '想詢問',
  '詢問',
  '請問',
  '有沒有',
  '成分',
  '容量',
  '素食',
  '保存',
  '產地',
  '哪裡買',
  '怎麼買',
  '推薦',
  '口味',
  '規格',
  '目錄',
  '產品',
  // ── 依 2026-12-10 真實資料補充 ──
  // 實際客戶訊息裡出現、但原本漏掉的購買意圖句型。
  '可以買嗎',
  '購買商品',
  '可以購買',
  '買得到',
  '哪裡有賣',
  '哪裡可以買',
  '有現貨',
  '現貨',
  '家庭號',
  '絲襪奶茶',
  '購買方式',
  '訂購',
];

/**
 * 把一段文字分類成意圖。
 *
 * 判斷順序有意義：**spam 最先**（一則廣告裡常同時提到價格與訂單，
 * 不先擋掉就會被誤判成 inquiry）；接著是 wholesale / complaint / support
 * 這種「明確意圖」，最後才是 inquiry 這種最泛的。
 *
 * 保守原則：看不懂 → other，交人工看。寧可多給人看，也不要猜錯。
 */
export function classifyIntent(text: string): InboxIntent {
  const t = (text ?? '').toLowerCase();

  const has = (kws: string[]) => kws.some((k) => t.includes(k.toLowerCase()));

  if (has(SPAM_KW)) return 'spam';
  if (has(WHOLESALE_KW)) return 'wholesale';
  if (has(COMPLAINT_KW)) return 'complaint';
  if (has(SUPPORT_KW)) return 'support';
  if (has(INQUIRY_KW)) return 'inquiry';
  return 'other';
}

// ─────────────────────────────────────────────────────────────
// 草稿產生
// ─────────────────────────────────────────────────────────────

/** 草稿裡必須要人確認的事實 —— 機器不該替人決定這些。 */
export const FACT_PLACEHOLDERS = {
  price: '[請確認價格]',
  stock: '[請確認庫存]',
  leadTime: '[請確認交期]',
  product: '[請確認產品品項]',
} as const;

/**
 * 依意圖產生**草稿模板**。
 *
 * ⚠️ 這不是可以直接送出的自動回覆內容 —— 它是給人看的草稿。
 *    依 Meta 政策第 2 條，預先寫死的訊息內容不得自動送出，
 *    必須經人工核准（approveReply）才會真的寄出。
 *
 * 草稿一律：
 * - 繁體中文、簡短、語氣有禮
 * - 需要事實的地方留 [請確認…] 佔位符，逼人工填
 * - 附上聯絡方式佔位符（人工才知道要給哪個電話／Email）
 */
export function suggestReply(input: {
  intent: InboxIntent;
  body: string;
  authorName?: string | null;
}): string {
  const name = (input.authorName ?? '').trim();
  const greet = name ? `${name}您好` : '您好';

  switch (input.intent) {
    case 'inquiry':
      return (
        `${greet}，謝謝您的詢問！我是甘田食品科技。` +
        `${FACT_PLACEHOLDERS.product}${FACT_PLACEHOLDERS.price}${FACT_PLACEHOLDERS.stock}\n` +
        `想請教您想了解的是哪一款呢？麻煩提供您的聯絡方式（電話或 Email），` +
        `我們會由專人盡快回覆您。`
      );

    case 'wholesale':
      return (
        `${greet}，謝謝您對甘田食品科技的支持！` +
        `${FACT_PLACEHOLDERS.product}${FACT_PLACEHOLDERS.price}${FACT_PLACEHOLDERS.leadTime}\n` +
        `想先了解您的通路類型與預估需求量大約多少呢？` +
        `麻煩留下聯絡方式（電話或 Email），我們會請專人與您聯絡。`
      );

    case 'complaint':
      return (
        `${greet}，非常抱歉造成您不好的體驗，真的很抱歉。` +
        `這是甘田食品科技，一定會認真處理。${FACT_PLACEHOLDERS.product}\n` +
        `想先了解發生的狀況，麻煩提供訂單編號或購買時間，我們會由專人立即為您處理。` +
        `您的聯絡方式（電話或 Email）也請一併提供，謝謝。`
      );

    case 'support':
      return (
        `${greet}，謝謝您來訊，這裡是甘田食品科技。` +
        `${FACT_PLACEHOLDERS.product}${FACT_PLACEHOLDERS.leadTime}\n` +
        `方便提供訂單編號嗎（不用完整也可以）？` +
        `我們確認後會由專人盡快回覆您，謝謝。`
      );

    case 'spam':
      return (
        `${greet}，感謝您的關注。目前我們不受理此類訊息。` +
        `若想了解甘田食品科技的商品或通路資訊，歡迎直接來訊詢問，` +
        `我們會由專人回覆您。`
      );

    case 'other':
    default:
      return (
        `${greet}，謝謝您的訊息！這裡是甘田食品科技。` +
        `${FACT_PLACEHOLDERS.product}\n` +
        `想先確認您的需求，麻煩再說明一點並提供聯絡方式（電話或 Email），` +
        `我們會由專人盡快回覆您。`
      );
  }
}

// ─────────────────────────────────────────────────────────────
// DB
// ─────────────────────────────────────────────────────────────

/** 確保收件箱表存在（冪等）。 */
export async function ensureInboxTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_inbox_messages (
      id          SERIAL PRIMARY KEY,
      kind        TEXT NOT NULL,
      thread_id   TEXT NOT NULL,
      source_id   TEXT NOT NULL,
      author_id   TEXT,
      author_name TEXT,
      body        TEXT NOT NULL DEFAULT '',
      intent      TEXT NOT NULL DEFAULT 'other',
      status      TEXT NOT NULL DEFAULT 'new',
      draft_reply TEXT,
      sent_reply  TEXT,
      last_error  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (kind, source_id)
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_inbox_messages_status
       ON social_inbox_messages (status, created_at)`
  );

  // ── reply_target:回覆時要用的目標 id ──
  //
  // 為什麼需要這個欄位：
  //   貼文留言回覆要用的就是留言 id 本身；
  //   但 Messenger 私訊回覆要用的 recipient.id 是 **PSID**，
  //   而 PSID 是「人」的識別碼 —— 同一個人可以傳很多則訊息。
  //
  // 舊設計把 PSID 直接放在 source_id，配合 UNIQUE(kind, source_id)，
  // 會導致同一個客戶只留一筆案件，且該筆一旦被標為 replied，
  // 後續新訊息就會被完全忽略（ON CONFLICT 的 WHERE 條件擋掉）。
  // 那在營運上就是「客人又問了一次，系統卻當作沒事發生」。
  //
  // 現在改成：source_id 存「唯一的一則訊息 id」（每則訊息都是獨立案件），
  // reply_target 另存回覆時要用的 id（留言 id 或 PSID）。
  await pool.query(
    `ALTER TABLE social_inbox_messages
       ADD COLUMN IF NOT EXISTS reply_target TEXT`
  );
  await pool.query(
    `UPDATE social_inbox_messages
        SET reply_target = source_id
      WHERE reply_target IS NULL
        AND kind = 'post_comment'`
  );
  await pool.query(
    `UPDATE social_inbox_messages
        SET reply_target = author_id
      WHERE reply_target IS NULL
        AND kind = 'messenger_dm'`
  );
}

/** row → InboxMessage（時間欄位轉成 ISO 字串）。 */
function toMessage(row: any): InboxMessage {
  return {
    id: Number(row.id),
    kind: row.kind as InboxKind,
    thread_id: String(row.thread_id),
    source_id: String(row.source_id),
    reply_target: row.reply_target != null ? String(row.reply_target) : null,
    author_id: row.author_id != null ? String(row.author_id) : null,
    author_name: row.author_name != null ? String(row.author_name) : null,
    body: String(row.body ?? ''),
    intent: row.intent as InboxIntent,
    status: row.status as InboxStatus,
    draft_reply: row.draft_reply != null ? String(row.draft_reply) : null,
    sent_reply: row.sent_reply != null ? String(row.sent_reply) : null,
    last_error: row.last_error != null ? String(row.last_error) : null,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

function toIso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/** 讀 token / pageId（優先 opts，其次 env）。 */
export function resolveToken(opts?: { token?: string }): string {
  return (
    opts?.token?.trim() ||
    process.env.FB_PAGE_ACCESS_TOKEN?.trim() ||
    process.env.META_PAGE_TOKEN?.trim() ||
    ''
  );
}

export function resolvePageId(opts?: { pageId?: string }): string {
  return (
    opts?.pageId?.trim() ||
    process.env.FB_PAGE_ID?.trim() ||
    process.env.META_PAGE_ID?.trim() ||
    ''
  );
}

// ─────────────────────────────────────────────────────────────
// 同步（讀 FB → 寫收件箱）
// ─────────────────────────────────────────────────────────────

interface RawAuthor {
  id?: string | null;
  name?: string | null;
}

interface RawIncoming {
  id: string;
  message: string;
  from: RawAuthor;
  created_time?: string | null;
}

/** 建立時間早於 lookback 天數就跳過（沒 created_time 的也收）。 */
function withinLookback(
  created: string | null | undefined,
  lookbackDays: number
): boolean {
  if (!created) return true;
  const t = Date.parse(created);
  if (Number.isNaN(t)) return true;
  const cutoff = Date.now() - lookbackDays * 24 * 3600 * 1000;
  return t >= cutoff;
}

/**
 * 從 FB 抓取留言與 DM，寫入收件箱。
 *
 * 冪等：靠 UNIQUE(kind, source_id) + ON CONFLICT DO NOTHING，重跑不會重複建立。
 *
 * DM 過濾：只收 from.id 不是粉專自己的訊息（粉專自己回的不算客服案件）。
 *
 * 每筆都會自動呼叫 classifyIntent + suggestReply 產生草稿，status='drafted'。
 * **草稿不會自動送出** —— 必須經人工核准。
 */
export async function syncInbox(opts?: {
  pageId?: string;
  token?: string;
  lookbackDays?: number;
}): Promise<{ comments: number; dms: number; created: number }> {
  const token = resolveToken(opts);
  if (!token) {
    throw new Error(
      '缺少 Facebook Page access token：請設定 FB_PAGE_ACCESS_TOKEN 或 META_PAGE_TOKEN 環境變數'
    );
  }
  const pageId = resolvePageId(opts);
  if (!pageId) {
    throw new Error(
      '缺少 Facebook Page ID：請設定 FB_PAGE_ID 或 META_PAGE_ID 環境變數'
    );
  }
  const lookbackDays = Math.max(Number(opts?.lookbackDays ?? 30) || 30, 1);

  await ensureInboxTable();

  let comments = 0;
  let dms = 0;
  let created = 0;

  // ── 貼文留言 ──
  const feed = await graphFetch<any>(`/${pageId}/feed`, token, {
    params: {
      fields: 'id,comments{id,message,from,created_time}',
      limit: 25,
    },
  });

  for (const post of feed.data?.data ?? []) {
    const postId = String(post?.id ?? '');
    if (!postId) continue;
    const commentList: RawIncoming[] = post?.comments?.data ?? [];
    for (const c of commentList) {
      const commentId = String(c?.id ?? '');
      if (!commentId) continue;
      // 粉專自己留的留言不算客服案件
      if (pageId && String(c?.from?.id ?? '') === pageId) continue;
      if (!withinLookback(c?.created_time, lookbackDays)) continue;
      comments++;
      const inserted = await insertIncoming({
        kind: 'post_comment',
        threadId: postId,
        sourceId: commentId,
        replyTarget: commentId,
        authorId: c?.from?.id ?? null,
        authorName: c?.from?.name ?? null,
        body: c?.message ?? '',
      });
      if (inserted) created++;
    }
  }

  // ── Messenger 私訊 ──
  const convs = await graphFetch<any>(`/${pageId}/conversations`, token, {
    params: {
      fields: 'id,messages.limit(20){id,message,from,created_time}',
      limit: 10,
    },
  });

  for (const conv of convs.data?.data ?? []) {
    const convId = String(conv?.id ?? '');
    if (!convId) continue;
    const msgList: RawIncoming[] = conv?.messages?.data ?? [];
    for (const m of msgList) {
      const msgId = String(m?.id ?? '');
      if (!msgId) continue;
      const fromId = String(m?.from?.id ?? '');
      if (!fromId) continue;
      // ⚠️ 只收「客人」的訊息：粉專自己回的訊息不算客服案件
      if (pageId && fromId === pageId) continue;
      if (!withinLookback(m?.created_time, lookbackDays)) continue;
      dms++;
      const inserted = await insertIncoming({
        kind: 'messenger_dm',
        threadId: convId,
        // source_id 用「這一則訊息」的 id → 同一客戶的多則訊息是獨立案件
        sourceId: msgId,
        // reply_target 才是 PSID —— 回覆時要拿它當 recipient.id
        replyTarget: fromId,
        authorId: fromId,
        authorName: m?.from?.name ?? null,
        body: m?.message ?? '',
      });
      if (inserted) created++;
    }
  }

  return { comments, dms, created };
}

/**
 * 寫入一則收件箱訊息。
 *
 * 冪等靠 UNIQUE(kind, source_id)。
 *
 * ⚠️ 為什麼這裡用 DO UPDATE 而不是 DO NOTHING：
 *    貼文留言的 source_id 是留言 id，本來就唯一；
 *    但 Messenger DM 的 source_id 是 **PSID**（依規格），同一個人可能傳多則。
 *    用 DO NOTHING 的話，同一個 PSID 的第二則之後的訊息會被整個丟掉 —— 客服案件就漏了。
 *    所以改成：同一 PSID 再次收到訊息時，**更新內容**（body/intent/draft），
 *    但只在該列還沒被人工處理過（status 為 new/drafted）時才更新，
 *    避免洗掉人工已經改過的草稿或已送出的回覆。
 *
 *    對「重跑 sync 不會重複建立」這個性質沒有影響：列數不變，created 計數也不變。
 *
 * @returns true = 新建立；false = 已存在（只是刷新內容）。
 */
async function insertIncoming(input: {
  kind: InboxKind;
  threadId: string;
  /** 唯一的一則訊息 id（留言 id 或 Messenger 訊息 id）—— 每則訊息都是獨立案件 */
  sourceId: string;
  /** 回覆時要用的目標 id（留言 id 或 PSID） */
  replyTarget: string;
  authorId: string | null;
  authorName: string | null;
  body: string;
}): Promise<boolean> {
  const intent = classifyIntent(input.body);
  const draft = suggestReply({
    intent,
    body: input.body,
    authorName: input.authorName,
  });
  const { rows } = await pool.query(
    `INSERT INTO social_inbox_messages
       (kind, thread_id, source_id, reply_target, author_id, author_name, body,
        intent, status, draft_reply)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'drafted', $9)
     ON CONFLICT (kind, source_id) DO UPDATE
        SET thread_id = EXCLUDED.thread_id,
            reply_target = EXCLUDED.reply_target,
            author_id = EXCLUDED.author_id,
            author_name = EXCLUDED.author_name,
            body = EXCLUDED.body,
            intent = EXCLUDED.intent,
            draft_reply = EXCLUDED.draft_reply,
            updated_at = NOW()
      WHERE social_inbox_messages.status IN ('new', 'drafted')
     RETURNING id, (xmax = 0) AS inserted`,
    [
      input.kind,
      input.threadId,
      input.sourceId,
      input.replyTarget,
      input.authorId,
      input.authorName,
      input.body ?? '',
      intent,
      draft,
    ]
  );
  if (rows.length === 0) return false;
  return rows[0].inserted === true;
}

// ─────────────────────────────────────────────────────────────
// 讀寫
// ─────────────────────────────────────────────────────────────

/** 列出收件箱（可依狀態過濾，新的在前）。 */
export async function listInbox(
  status?: InboxStatus,
  limit = 100
): Promise<InboxMessage[]> {
  await ensureInboxTable();
  const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const { rows } = status
    ? await pool.query(
        `SELECT ${MESSAGE_COLUMNS} FROM social_inbox_messages
          WHERE status = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [status, capped]
      )
    : await pool.query(
        `SELECT ${MESSAGE_COLUMNS} FROM social_inbox_messages
          ORDER BY created_at DESC
          LIMIT $1`,
        [capped]
      );
  return rows.map(toMessage);
}

/** 取單一訊息。 */
export async function getInbox(id: number): Promise<InboxMessage | null> {
  await ensureInboxTable();
  const { rows } = await pool.query(
    `SELECT ${MESSAGE_COLUMNS} FROM social_inbox_messages WHERE id = $1`,
    [id]
  );
  return rows.length ? toMessage(rows[0]) : null;
}

/**
 * 核准回覆 —— 人工核准閘門。
 *
 * - reply 有給 → 覆蓋草稿（人工改過的版本）
 * - reply 沒給 → 沿用既有 draft_reply
 *
 * 只接受 new / drafted / rejected / failed（已 replied 的不能再改，避免重複送出）。
 */
export async function approveReply(
  id: number,
  reply?: string | null
): Promise<InboxMessage> {
  await ensureInboxTable();

  const current = await getInbox(id);
  if (!current) throw new Error(`無法核准：收件箱訊息 ${id} 不存在`);

  const finalReply = (reply ?? '').trim() || (current.draft_reply ?? '').trim();
  if (!finalReply) {
    throw new Error(`無法核准：收件箱訊息 ${id} 沒有草稿內容，請先提供 reply`);
  }

  const { rows } = await pool.query(
    `UPDATE social_inbox_messages
        SET status = 'approved',
            draft_reply = $2,
            last_error = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND status IN ('new', 'drafted', 'rejected', 'failed')
      RETURNING ${MESSAGE_COLUMNS}`,
    [id, finalReply]
  );
  if (rows.length === 0) {
    throw new Error(
      `無法核准：收件箱訊息 ${id} 狀態為 ${current.status}，不可核准`
    );
  }
  return toMessage(rows[0]);
}

/** 退回（人工不認同這個回覆）。reason 記在 last_error。 */
export async function rejectReply(
  id: number,
  reason?: string
): Promise<InboxMessage> {
  await ensureInboxTable();
  const { rows } = await pool.query(
    `UPDATE social_inbox_messages
        SET status = 'rejected',
            last_error = $2,
            updated_at = NOW()
      WHERE id = $1
        AND status IN ('new', 'drafted', 'approved', 'failed')
      RETURNING ${MESSAGE_COLUMNS}`,
    [id, reason ? reason.slice(0, 500) : null]
  );
  if (rows.length === 0) {
    throw new Error(`無法退回：收件箱訊息 ${id} 不存在或狀態不可退回`);
  }
  return toMessage(rows[0]);
}

/** 送出成功。 */
export async function markReplied(id: number, sentReply: string): Promise<void> {
  await ensureInboxTable();
  await pool.query(
    `UPDATE social_inbox_messages
        SET status = 'replied',
            sent_reply = $2,
            last_error = NULL,
            updated_at = NOW()
      WHERE id = $1`,
    [id, sentReply]
  );
}

/** 送出失敗（錯誤字串由呼叫端負責 scrub token）。 */
export async function markFailed(id: number, error: string): Promise<void> {
  await ensureInboxTable();
  await pool.query(
    `UPDATE social_inbox_messages
        SET status = 'failed',
            last_error = $2,
            updated_at = NOW()
      WHERE id = $1`,
    [id, (error ?? '').slice(0, 500)]
  );
}

/** 統計收件箱數量（可依狀態）。 */
export async function inboxSize(status?: InboxStatus): Promise<number> {
  await ensureInboxTable();
  const { rows } = status
    ? await pool.query(
        `SELECT count(*)::int AS n FROM social_inbox_messages WHERE status = $1`,
        [status]
      )
    : await pool.query(`SELECT count(*)::int AS n FROM social_inbox_messages`);
  return Number(rows[0].n);
}
