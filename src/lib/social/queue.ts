/**
 * 社群發布佇列 — 人工核准閘門
 *
 * Meta 發布是「對外公開」動作,所以流程多一道人工核准:
 *
 *   draft ──人工核准──▶ approved ──dispatch 取件──▶ publishing
 *      ▲                    │                          │
 *      │                    │                          ├─▶ published
 *      └──退回(rejected)─────┘                          ├─▶ needs_review
 *                                                        └─▶ approved(可重試時)
 *
 * ⚠️ 核心安全性質:**draft 絕對不會被 claimDue 取到**。
 *    也就是說沒有經過人工核准的內容,不可能被送出去。
 *
 * 用 Neon 的表當佇列(而不是記憶體):Vercel serverless 每次呼叫都是新 instance,
 * 記憶體佇列會遺失 —— 這跟 messaging/outbox 是同一個理由。
 */

import { pool } from '@/lib/db';
// ⭐ 2026-12-26：內容去重（貼文/回應前確認是否已貼過）
import {
  computeContentSignature,
  findExistingJobBySignature,
  shortSignature,
} from './dedup';
// ⭐ 2026-12-27：跨平台限制（字數、媒體…）的單一事實來源
import { checkGroupConstraints } from './platform-constraints';
// ⭐ 2026-12-28：媒體型別判斷的單一事實來源（副檔名 + 素材 route 兩種形態）
import { isVideoAssetUrl } from './media-kind';
// ⭐ 2026-12-29：貼文文字的共用處理（剝 marker + 算字元數）—— 單一事實來源
import { DRAFT_MARKER, stripDraftMarker } from './caption';
// ⭐ 2026-12-29：排定時間的合理性檢查（單一事實來源）
//    → 擋掉「Chrome datetime-local 打字打壞 → 垃圾值寫進正式庫」這類事故
import { validateScheduledFor } from './schedule-guard';

export type PublishStatus =
  | 'draft'
  | 'approved'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'needs_review'
  | 'rejected'
  // ⭐ 2026-12-28：軟關閉（可個別刪除未核准的貼文）—— 資料保留，只是從佇列移除
  | 'deleted';

export type SocialPlatform = 'facebook' | 'instagram' | 'threads';

export const PUBLISH_STATUSES: readonly PublishStatus[] = [
  'draft',
  'approved',
  'publishing',
  'published',
  'failed',
  'needs_review',
  'rejected',
  'deleted',
];

export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = [
  'facebook',
  'instagram',
  'threads',
];

export interface PublishJob {
  id: number;
  platform: SocialPlatform;
  target_account_id: string; // Page id / IG id / Threads user id
  media_path: string | null; // 本地路徑
  media_url: string | null; // 公開 URL(IG/Threads 必填)
  /**
   * ⭐ 2026-12-26：多圖輪播（Threads CAROUSEL）。
   *   圖片網址陣列，順序 = 輪播順序。空陣列 = 單圖（用 media_url）。
   *   ⚠️ 單圖貼文的 media_url 仍然要填（相容舊邏輯與舊資料）。
   */
  media_urls: string[];
  /**
   * ⭐ 2026-12-26：賣場 QR Code 圖網址。
   *   產品篇貼文的最後一張圖（會被自動附加到 media_urls 尾端）。
   */
  qr_code_url: string | null;
  /**
   * ⭐ 2026-12-26：內容類型。
   *   'culture' = 文化／知識篇（主力）；'product' = 產品篇（含 QR Code）。
   */
  content_type: string;
  /**
   * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
   *   分類標籤（例如「港式暗語」「產品」「新品」「過年」）。
   *   一則草稿可以掛多個 tag；審核台可依 tag 篩選。
   */
  tags: string[];
  caption: string;
  status: PublishStatus;
  attempts: number;
  content_id: string | null;
  permalink: string | null;
  last_error: string | null;
  retryable: boolean | null;
  approved_at: string | null;
  published_at: string | null;
  scheduled_for: string | null;
  /**
   * 串文用：這筆要回覆哪一筆 job（指向同一則串的主貼）。
   * ⚠️ 2026-12-25 新增。主貼發布後 dispatcher 會帶入主貼的 media id
   *    作為 reply_to_id（Threads 官方參數）。
   */
  reply_to_job_id: number | null;
  /**
   * ⭐ 2026-12-26：回覆延遲秒數（相對主貼**發布**時間）。
   *
   *   90  = 發布後 90 秒自回串（playbook §2.3：串深度直接翻倍）
   *   1800 = 發布後 30 分鐘再回一則（playbook §6：前 30 分鐘守著互動）
   *
   *   NULL = 主貼或非延遲回覆。
   */
  reply_after_seconds: number | null;
  /**
   * ⭐ 2026-12-26：回覆的敘事角色（決定用哪組模板產生文案）。
   *   'supplement' = 補充主文沒說完的
   *   'reflect'    = 換個角度重述／自我提問
   */
  reply_style: string | null;
  /** ⭐ 2026-12-26：內容簽章（去重用） */
  content_signature?: string | null;
  /**
   * ⭐ 2026-12-27：內容群組 id。
   *
   * 同一則內容發多平台時，三筆 job 共用同一個值
   * → 審核台合成一張卡片、三平台勾選、一次核准。
   *
   * NULL = 單一平台貼文（沒有群組概念）。
   */
  content_group_id?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * 發布結果的結構性描述。
 *
 * 刻意在此地自己定義一份(而不是 import publisher 模組)，
 * 這樣 publisher 模組還沒生出來時 queue 依然可以編譯。
 * publisher 回傳的 PublishResult 只要結構相容即可。
 */
export interface PublishOutcome {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
}

/** 建立草稿的輸入。 */
export interface CreateDraftInput {
  platform: SocialPlatform;
  target_account_id: string;
  media_path?: string | null;
  media_url?: string | null;
  /**
   * ⭐ 2026-12-26：多圖輪播（Threads CAROUSEL）。順序 = 輪播順序。
   *   會自動把 qr_code_url 附加到最後（若未重複）。
   */
  media_urls?: string[] | null;
  /** ⭐ 2026-12-26：賣場 QR Code 圖（產品篇最後一張） */
  qr_code_url?: string | null;
  /** ⭐ 2026-12-26：'culture' | 'product' */
  content_type?: string | null;
  /**
   * ⭐ 2026-12-27：內容群組 id（同一則內容發多平台時共用）。
   *
   * 不給 → 自動用內容簽章當群組 id
   * （同一則內容建三平台 → 三筆自然共用同一個群組 → 審核台合成一張卡片）。
   */
  content_group_id?: string | null;
  caption: string;
  /**
   * 串文用：這筆要回覆哪一筆 job（主貼）。
   * ⚠️ 2026-12-25 新增。
   */
  reply_to_job_id?: number | null;
  /**
   * ⭐ 2026-12-26：回覆延遲秒數（相對主貼發布時間）。
   *   90 = 發布後 90 秒；1800 = 發布後 30 分鐘。
   */
  reply_after_seconds?: number | null;
  /**
   * ⭐ 2026-12-26：回覆敘事角色（'supplement' | 'reflect'）。
   */
  reply_style?: string | null;
}

/**
 * ⭐ 2026-12-26：內容重複錯誤。
 *
 * 呼叫 `createDraft()` 時若發現同一平台 + 同一帳號已有相同內容 → 丟這個。
 *
 * 為什麼是拋錯而不是回 null：
 *   呼叫端（排程腳本、回覆鏈）必須**明確知道**「這則被擋了」，
 *   否則會以為建立成功 → 內容池的進度指標會錯亂。
 */
export class DuplicateContentError extends Error {
  readonly existingJobId: number;
  readonly existingStatus: string;

  constructor(message: string, existingJobId: number, existingStatus: string) {
    super(message);
    this.name = 'DuplicateContentError';
    this.existingJobId = existingJobId;
    this.existingStatus = existingStatus;
  }
}

/** 預設最大重試次數。 */
export const DEFAULT_MAX_ATTEMPTS = 3;

const JOB_COLUMNS = `
  id, platform, target_account_id, media_path, media_url, caption,
  status, attempts, content_id, permalink, last_error, retryable,
  approved_at, published_at, scheduled_for, reply_to_job_id,
  media_urls, qr_code_url, content_type,
  reply_after_seconds, reply_style, content_signature, content_group_id,
  tags,
  created_at, updated_at`;

/** 確保佇列表存在(冪等)。 */
export async function ensurePublishTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_publish_jobs (
      id                SERIAL PRIMARY KEY,
      platform          TEXT NOT NULL,
      target_account_id TEXT NOT NULL,
      media_path        TEXT,
      media_url         TEXT,
      caption           TEXT NOT NULL DEFAULT '',
      status            TEXT NOT NULL DEFAULT 'draft',
      attempts          INTEGER NOT NULL DEFAULT 0,
      max_attempts      INTEGER NOT NULL DEFAULT 3,
      content_id        TEXT,
      permalink         TEXT,
      last_error        TEXT,
      retryable         BOOLEAN,
      approved_at       TIMESTAMPTZ,
      published_at      TIMESTAMPTZ,
      scheduled_for     TIMESTAMPTZ,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // 舊表可能沒有這個欄位（冪等補上）
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ`
  );
  // ⚠️ 2026-12-25：串文用 —— 這筆要回覆哪一筆 job（指向同一則串的主貼）。
  //    dispatcher 會在主貼發布後，把主貼的 media id 填進這筆的 reply_to_id。
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS reply_to_job_id INTEGER`
  );
  // ⚠️ 2026-12-26：多圖輪播 + QR Code + 內容類型
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS media_urls JSONB DEFAULT '[]'::jsonb`
  );
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS qr_code_url TEXT`
  );
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS content_type TEXT DEFAULT 'product'`
  );
  // ⭐ 2026-12-26：內容簽章（去重用）
  //    SHA256(正規化文字 + 媒體清單) 前 16 碼 → 貼文/回應前確認是否已貼過
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS content_signature VARCHAR(16)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_jobs_signature
       ON social_publish_jobs (platform, target_account_id, content_signature)`
  );
  // ⭐ 2026-12-27：連續失敗計數 + 錯誤指紋（熔斷用）
  //    consecutive_failures = 同一個錯誤指紋連續失敗幾次
  //    last_error_fingerprint = 上一個錯誤的指紋
  //    （attempts 是累計的，不能用來判斷「連續」）
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0`
  );
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS last_error_fingerprint VARCHAR(64)`
  );
  // ⭐ 2026-12-26：回覆鏈（自回串加速）
  //    reply_after_seconds = 相對主貼發布時間的延遲（90 = 90 秒自回串）
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS reply_after_seconds INTEGER`
  );
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS reply_style TEXT`
  );
  // ⚠️ 2026-12-27：內容群組（同一則內容發多平台 → 三筆 job 共用一個 group id）
  //    審核台合成一張卡片、三平台勾選、一次核准。
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS content_group_id TEXT`
  );
  // ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
  //    → 每則草稿可以掛多個 tag（例如「港式暗語」「產品」「新品」）
  //    → 審核台可以依 tag 篩選／分類
  //
  //    用 TEXT[]（陣列）而非關聯表：
  //    - tag 數量少、沒有跨貼文統計需求 → 陣列最省事
  //    - 一張草稿多個 tag 是常態（「暗語」＋「三平台」）
  //    - 不需要 JOIN、不需要額外的 table
  await pool.query(
    `ALTER TABLE social_publish_jobs
       ADD COLUMN IF NOT EXISTS tags TEXT[] DEFAULT '{}'::text[]`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_jobs_tags
       ON social_publish_jobs USING GIN (tags)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_publish_jobs_group
       ON social_publish_jobs (content_group_id)
       WHERE content_group_id IS NOT NULL`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_publish_jobs_reply_to
       ON social_publish_jobs (reply_to_job_id)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_publish_jobs_type_sched
       ON social_publish_jobs (content_type, scheduled_for)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_publish_jobs_sched
       ON social_publish_jobs (status, scheduled_for)`
  );
}

/** 建立一份草稿 —— 狀態一定是 draft,不會自動發。 */
export async function createDraft(input: CreateDraftInput): Promise<PublishJob> {
  await ensurePublishTable();

  // ── ⭐ 2026-12-26 去重閘門（Isaac：「在貼文及回應前先確認是否已貼過」）──
  //
  // 這裡是**所有** draft 建立路徑的共同入口（每日排程、週五批次、回覆鏈、手動建立）
  // → 擋在這裡 = 一道閘門擋住所有來源。
  //
  // 判定基準：同一平台 + 同一目標帳號 + 相同內容簽章（正規化文字 + 媒體清單）
  //
  // ⚠️ 簽章用的媒體清單要**包含 media_url fallback**，但存進 DB 的 media_urls
  //    **不能**包含它 —— 否則影片草稿的 media_urls 會被塞進影片網址
  //    （影片不該當配圖 → 實測 video-media-keep 測試失敗）。
  const signatureMedia = buildMediaUrls(
    input.media_urls,
    input.qr_code_url,
    input.media_url
  );
  const storedMediaUrls = buildMediaUrls(input.media_urls, input.qr_code_url);
  const signature = shortSignature(
    computeContentSignature(input.caption, signatureMedia, input.media_url)
  );

  const existing = await findExistingJobBySignature(
    input.platform,
    input.target_account_id,
    signature
  );
  if (existing) {
    throw new DuplicateContentError(
      `內容重複：#${existing.id}（${existing.status}）已存在相同內容，不再重複建立`,
      existing.id,
      existing.status
    );
  }

  const { rows } = await pool.query(
    `INSERT INTO social_publish_jobs
       (platform, target_account_id, media_path, media_url, caption, status,
        reply_to_job_id, media_urls, qr_code_url, content_type,
        reply_after_seconds, reply_style, content_signature, content_group_id)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
     RETURNING ${JOB_COLUMNS}`,
    [
      input.platform,
      input.target_account_id,
      input.media_path ?? null,
      input.media_url ?? null,
      input.caption ?? '',
      input.reply_to_job_id ?? null,
      JSON.stringify(storedMediaUrls),
      input.qr_code_url ?? null,
      input.content_type ?? 'product',
      input.reply_after_seconds ?? null,
      input.reply_style ?? null,
      signature,
      // ⭐ 2026-12-27：內容群組
      //   呼叫端沒指定 → 用簽章當群組 id（同一內容的三平台自然共用同一個值）
      input.content_group_id ?? `g-${signature}`,
    ]
  );
  return normalizeJob(rows[0]);
}

/**
 * ⭐ 2026-12-26：組出實際要用的圖片清單。
 *
 * 規則：
 *   1. media_urls 為主（順序即輪播順序）
 *   2. 若為空但有 media_url → 單圖（回傳 [media_url]）
 *   3. qr_code_url 自動附加到最後（產品篇的最後一張是賣場 QR Code）
 *   4. 去重（保留第一次出現的位置）
 */
export function buildMediaUrls(
  mediaUrls?: string[] | null,
  qrCodeUrl?: string | null,
  fallbackMediaUrl?: string | null
): string[] {
  const list: string[] = [];
  const push = (u: string | null | undefined) => {
    if (u && u.trim() && !list.includes(u.trim())) list.push(u.trim());
  };

  for (const u of mediaUrls ?? []) push(u);
  if (list.length === 0) push(fallbackMediaUrl);
  push(qrCodeUrl); // QR Code 一律放最後

  return list;
}

/**
 * ⭐ 2026-12-26：把 DB 回傳的 jsonb 欄位轉成 TS 型別。
 *
 * ⚠️ 2026-12-27 修的 bug：timestamp 欄位（scheduled_for / approved_at /
 *    published_at / created_at / updated_at）**沒有轉成字串**。
 *    Postgres 的 timestamp 欄位經 node-postgres 會回傳 JS `Date` 物件，
 *    而 `PublishJob` 宣告的是 `string | null` → 型別與實際不符。
 *    → 後果：兩個「同一個時間」用 `===` 或 `new Set()` 比較會判定為不同
 *      （Date 物件參考不同）→ 群組核准的「三平台同一時間」驗證會失敗。
 *    → 一律轉 ISO 字串。
 */
export function normalizeJob(row: Record<string, unknown>): PublishJob {
  let mediaUrls: string[] = [];
  const raw = row.media_urls;
  if (Array.isArray(raw)) {
    mediaUrls = raw.map((v) => String(v)).filter(Boolean);
  } else if (typeof raw === 'string' && raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) mediaUrls = parsed.map((v) => String(v)).filter(Boolean);
    } catch {
      mediaUrls = [];
    }
  }

  /** timestamp → ISO 字串（Date 物件或字串都收） */
  const ts = (v: unknown): string | null => {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v.toISOString();
    const s = String(v);
    return s || null;
  };

  return {
    ...(row as unknown as PublishJob),
    media_urls: mediaUrls,
    qr_code_url: row.qr_code_url ? String(row.qr_code_url) : null,
    content_type: row.content_type ? String(row.content_type) : 'product',
    reply_after_seconds:
      row.reply_after_seconds === null || row.reply_after_seconds === undefined
        ? null
        : Number(row.reply_after_seconds),
    reply_style: row.reply_style ? String(row.reply_style) : null,
    content_group_id: row.content_group_id ? String(row.content_group_id) : null,
    // ⭐ 2026-12-29：tags（TEXT[]）→ 一律轉成 string[]
    tags: Array.isArray(row.tags)
      ? (row.tags as unknown[]).map((v) => String(v)).filter(Boolean)
      : [],
    // ⚠️ timestamp 一律轉 ISO 字串（見上方說明）
    scheduled_for: ts(row.scheduled_for),
    approved_at: ts(row.approved_at),
    published_at: ts(row.published_at),
    created_at: ts(row.created_at) ?? new Date().toISOString(),
    updated_at: ts(row.updated_at) ?? new Date().toISOString(),
  };
}

/**
 * 人工核准。只接受 draft / rejected。
 *
 * 其他狀態(例如 approved / publishing / published)一律拒絕 ——
 * 避免重複核准造成重複發佈。
 *
 * ⚠️ 2026-12-25：新增 scheduledFor 參數,讓核准時可以指定發布時間。
 *   安全規則:排定時間**不得早於當下** —— 否則會立刻被 dispatcher 取走送出,
 *   等於繞過人工覆核的節奏控制。違反時直接丟錯,不做靜默修正。
 *
 * @param scheduledFor 指定發布時間(new Date)。不給則沿用原值。
 */
export async function approve(
  id: number,
  scheduledFor?: Date | null
): Promise<PublishJob> {
  await ensurePublishTable();

  // 排定時間不得早於當下
  if (scheduledFor != null) {
    if (!(scheduledFor instanceof Date) || Number.isNaN(scheduledFor.getTime())) {
      throw new Error('排定時間格式無效');
    }
    if (scheduledFor.getTime() < Date.now() - 1000) {
      throw new Error('排定時間不得早於當下');
    }
    // 🔴 2026-12-29：加「未來時間上限」檢查
    //   實測事故：Chrome 的 datetime-local 輸入框把「2027/1/1 08:30」整串
    //   吃進年份段 → 值變成 0711-02-02 → 核准時變成 2028-02-01
    //   → 原本只有「不得早於當下」→ 垃圾值靜默寫進正式庫
    const guard = validateScheduledFor(scheduledFor);
    if (!guard.ok) {
      throw new Error(guard.reason ?? '排定時間不合理');
    }
  }

  const { rows } = await pool.query(
    scheduledFor
      ? `UPDATE social_publish_jobs
          SET status = 'approved', approved_at = NOW(), updated_at = NOW(),
              last_error = NULL,
              scheduled_for = $2
        WHERE id = $1 AND status IN ('draft', 'rejected')
        RETURNING ${JOB_COLUMNS}`
      : `UPDATE social_publish_jobs
          SET status = 'approved', approved_at = NOW(), updated_at = NOW(),
              last_error = NULL
        WHERE id = $1 AND status IN ('draft', 'rejected')
        RETURNING ${JOB_COLUMNS}`,
    scheduledFor ? [id, scheduledFor.toISOString()] : [id]
  );
  if (rows.length === 0) {
    throw new Error(`無法核准:job ${id} 不存在或狀態不為 draft/rejected`);
  }
  return normalizeJob(rows[0]);
}

/**
 * ⭐ 2026-12-28：只核准主貼的**自回覆鏈**（不碰主貼本身）。
 *
 * 為什麼要拆開
 * ------------
 * 群組三平台一次核准時，`approveGroup()` 已經把主貼改成 approved。
 * 路由接著呼叫 `approveWithReplies()` → 它會再呼叫 `approve()` → 主貼已是 approved
 * → `approve()` 的 WHERE 只撈 draft/rejected → **回傳 0 列 → throw**
 *   「無法核准:job 4727 不存在或狀態不為 draft/rejected」
 * → 整個 route catch → 回 409 → 前端紅色錯誤框
 * → 但**前面幾筆其實已經核准並排定成功了** → Isaac 看到
 *    「核準沒成功，但排程已經有出現了」。
 *
 * → 所以把「核准回覆鏈」獨立出來，群組流程只呼叫它。
 */
export async function approveReplyChain(
  mainJobId: number
): Promise<number[]> {
  await ensurePublishTable();
  // 🔴 2026-12-29：撈 `draft` **和** `rejected`
  //   實測事故：IG 的自回覆被 Isaac 退回（status='rejected'）後，
  //   主貼再核准時 → 這裡只撈 draft → 永遠撈不到 → 自回覆永遠不會發
  //   （實測：#5284 / #5285 是 rejected，IG 主貼 #5283 卻是 approved）
  //   → rejected 的語意是「人工退回、可再送出」→ 應該能重新核准
  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'approved', approved_at = NOW(), updated_at = NOW(),
            last_error = NULL
      WHERE reply_to_job_id = $1
        AND status IN ('draft', 'rejected')
      RETURNING id`,
    [mainJobId]
  );
  return rows.map((r) => Number(r.id));
}

/**
 * 🔴 2026-12-28：確保主貼**有**回覆鏈，沒有就補建，然後連帶核准。
 *
 * 為什麼需要（實測事故）
 * ----------------------------
 * Isaac：「4 分鐘並沒有第一則回覆」
 *
 * 根因：`createReplyChain()` 只在**建立草稿當下**跑。
 * 12-26 建的那批草稿（第一版程式）→ 永遠沒有回覆鏈 → 主貼發出去也沒有自回覆。
 * 實測：46 筆主貼裡只有 1 筆有回覆鏈。
 *
 * → 光靠 backfill 腳本不夠 → **未來**每一筆都要保證有。
 *   → 放在**核准時**（最後一道關卡）→ 結構性修好。
 *
 * 為什麼放在核准時
 * ----------------
 *   - 建立草稿的路徑很多（每日排程 / 週五批次 / 手動 API / 腳本）→ 容易漏
 *   - 核准只有一條路徑 → 不會漏
 *
 * ⚠️ 動態 import：reply-chain.ts 匯入本檔（createDraft）→ 直接 import 會循環相依。
 *
 * @param mainJobId 主貼 job id
 * @returns 被連帶核准的回覆 job id 陣列
 */
export async function ensureAndApproveReplyChain(
  mainJobId: number
): Promise<number[]> {
  await ensurePublishTable();

  const main = await getJob(mainJobId);
  if (!main) return [];

  // 已經有回覆鏈 → 直接連帶核准
  const { rows: existing } = await pool.query(
    `SELECT id FROM social_publish_jobs WHERE reply_to_job_id = $1 LIMIT 1`,
    [mainJobId]
  );

  if (existing.length === 0) {
    // 沒有 → 補建（動態 import，避免與 reply-chain.ts 循環相依）
    //
    // ⚠️ 2026-12-28：補建失敗**不能**讓主貼的核准失敗。
    //    - createDraft() 有去重閘門 → 兩則主貼文案相同時會撞 DuplicateContentError
    //    - 主貼發不出去 → Isaac 的內容整個卡住 → 比沒有自回覆更糟
    // → 補建失敗只記錄，不中斷核准。
    try {
      const { ensureReplyChain } = await import('./reply-chain');
      await ensureReplyChain(mainJobId, stripDraftMarker(main.caption ?? ''), {
        platform: main.platform,
        target_account_id: main.target_account_id,
        media_url: null, // ⚠️ 回覆一律純文字
        media_path: null,
      });
    } catch (e) {
      console.error(
        `[social/queue] 補建回覆鏈失敗（主貼 ${mainJobId}）: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
    }
  }

  return approveReplyChain(mainJobId);
}

/**
 * ⭐ 2026-12-27：核准一則主貼時，**連帶核准它的回覆鏈**。
 *
 * 為什麼需要
 * ----------
 * Isaac：「在發文後同時馬上貼第一個回覆，在設定時 15 分鐘發第二個不同內容的回覆」
 * → 回覆是「發文後的固定動作」，不是要他另外裁決的內容。
 *
 * 但原本回覆鏈建出來就是 `draft` → 主貼核准了、回覆還躺在 draft
 * → dispatcher 的 claimDue 只取 `approved` → 回覆永遠不會發。
 * → Isaac 每次都要在審核台另外按兩次「核准」才會有回覆。
 *
 * → 改成：**核准主貼 = 同時核准它的回覆鏈**。
 *
 * ⚠️ 透明性：回覆文案在審核台是**看得到、也編輯得到**的（草稿一併顯示），
 *    Isaac 看到的「核准」按鈕旁會寫明「含 N 則自回覆」。
 *    → 人工裁決仍然成立，只是裁決範圍包含它的自回串。
 *
 * ⚠️ 只帶「主貼自己的」回覆鏈（reply_to_job_id = 這筆），
 *    不會連帶核准別的主貼的回覆。
 *
 * ⭐ 2026-12-28 修正：已核准的 job 要**跳過**，不是丟錯。
 *   （群組一次核准三平台時，其中一筆可能先前已核准 → 不該讓整批失敗）
 *
 * @returns 被連帶核准的回覆 job id 陣列
 */
export async function approveWithReplies(
  id: number,
  scheduledFor?: Date | null
): Promise<{ job: PublishJob; replyIds: number[]; alreadyApproved?: boolean }> {
  // 先查狀態：已是 approved → 直接回傳（不再重複核准）
  const existing = await getJob(id);
  if (existing && existing.status === 'approved') {
    return { job: existing, replyIds: [], alreadyApproved: true };
  }

  const job = await approve(id, scheduledFor);
  // 🔴 2026-12-28：改成「確保有回覆鏈 → 連帶核准」
  //    （舊版只連帶核准「已存在」的回覆 → 沒有回覆鏈的主貼就靜靜地沒有自回覆）
  const replyIds = await ensureAndApproveReplyChain(id);

  return { job, replyIds };
}

/**
 * ⭐ 2026-12-28：把欄位賦值轉成 SQL SET 子句。
 *
 * 🔴 為什麼需要這個函式（抽出來才能測）
 * --------------------------------------
 * Postgres 對**同一欄位賦值兩次**會直接報錯：
 *   `ERROR: multiple assignments to same column "media_url"`
 * → 整個 UPDATE 失敗 → Isaac 換不了媒體。
 *
 * 實測觸發路徑：把「圖片草稿」改成影片時，前端會同時送
 *   media_urls: []（圖片清單清空）
 *   media_url: '<影片網址>'（換成影片）
 * → 舊碼 push 兩次 media_url → 整個儲存失敗。
 *
 * → 這個函式保證：**每個欄位最多出現一次**（後者覆蓋前者）。
 *
 * @param entries [欄位名, 值] 的配對（可重複同欄位 → 後者贏）
 * @param startParam 參數編號的起點（$2 → 2）
 * @returns SET 子句陣列（不含 updated_at）
 */
export function buildUpdateAssignments(
  entries: Array<[string, unknown]>,
  startParam: number
): string[] {
  // Map → 同欄位重複賦值時「後者覆蓋前者」，只留一個
  const colValues = new Map<string, unknown>();
  for (const [col, value] of entries) colValues.set(col, value);

  const sets: string[] = [];
  let next = startParam;
  for (const [col, value] of colValues) {
    sets.push(`${col} = $${next}`);
    next += 1;
  }
  return sets;
}

/**
 * ⭐ 2026-12-27：取得一個內容群組裡的所有 job。
 *
 * Isaac：「同一個內容被核准三次」→「三個平台做成勾選，一次核准」
 */
export async function listGroupJobs(
  groupId: string
): Promise<PublishJob[]> {
  await ensurePublishTable();
  const { rows } = await pool.query(
    `SELECT ${JOB_COLUMNS}
       FROM social_publish_jobs
      WHERE content_group_id = $1
      ORDER BY id`,
    [groupId]
  );
  return rows.map((r) => normalizeJob(r));
}

/**
 * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
 *
 * 設定一則草稿的分類標籤。
 *
 * ⚠️ 安全語質（與 updateDraft 相同）：
 *   - 只改 status='draft' / 'rejected' 的 job
 *     （已 approved 的不能改 → 否則「實際發出去的」與「核准時看到的」不一致）
 *   - 回覆鏈（reply_to_job_id IS NOT NULL）**不參與**
 *     （自回覆跟著主貼走，不需要自己的分類）
 *
 * @param tags 分類標籤（空字串會被濾掉、trim、去重）
 */
export async function updateJobTags(
  id: number,
  tags: string[]
): Promise<{ ok: boolean; id: number; tags: string[]; reason?: string }> {
  await ensurePublishTable();

  const clean = Array.from(
    new Set(
      tags
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter((t) => t !== '')
    )
  ).slice(0, 20);

  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET tags = $2::text[], updated_at = NOW()
      WHERE id = $1
        AND status IN ('draft', 'rejected')
      RETURNING id`,
    [id, clean]
  );

  if (rows.length === 0) {
    const { rows: cur } = await pool.query(
      `SELECT status FROM social_publish_jobs WHERE id = $1`,
      [id]
    );
    if (cur.length === 0) {
      return { ok: false, id, tags: [], reason: `找不到 job ${id}` };
    }
    return {
      ok: false,
      id,
      tags: [],
      reason: `#${id} 狀態為 ${cur[0].status}，不可設定分類`,
    };
  }

  return { ok: true, id, tags: clean };
}

/**
 * ⭐ 2026-12-29 Isaac：「對三平台貼文要可以刪除」
 *
 * 一次軟關閉**整個群組**（同一則內容的三平台主貼 + 其自回覆鏈）。
 *
 * 為什麼需要
 * ----------
 * 單篇卡片有「刪除」按鈕（走 DELETE /api/social/publish/<id>），
 * 但群組卡片（三平台勾選那張）**完全沒有刪除入口**
 * → 而實測 162 筆草稿裡 117 筆（72%）在群組裡
 * → Isaac 看到的是一張卡片代表三平台，卻沒辦法整組刪掉。
 *
 * ⚠️ 甘田紅線：一律 UPDATE + soft-close，**禁止 DELETE 資料**
 *    → status → 'deleted'，caption / media / 簽章完整保留。
 *
 * 安全語質（與 softDeleteJob 相同）：
 *   - draft / rejected / needs_review / approved → 可刪
 *     （approved = 取消排程 + 軟關閉）
 *   - publishing / published → **不可刪**（已送出去的歷史）
 *   - 回覆鏈**要一起刪**（主貼都沒了，自回覆留著沒意義）
 */
export async function softDeleteGroup(
  groupId: string,
  reason?: string
): Promise<{
  ok: boolean;
  groupId: string;
  deleted: number;
  skipped: number;
  results: Array<{ id: number; platform: string; ok: boolean; reason?: string }>;
}> {
  await ensurePublishTable();

  const jobs = await listGroupJobs(groupId);
  const results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
  }> = [];
  let deleted = 0;
  let skipped = 0;

  for (const job of jobs) {
    const res = await softDeleteJob(job.id, reason);
    if (res.ok) {
      deleted += 1;
      results.push({ id: job.id, platform: job.platform, ok: true });
    } else {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: res.reason ?? '失敗',
      });
    }
  }

  return { ok: skipped === 0, groupId, deleted, skipped, results };
}

/**
 * ⭐ 2026-12-28：一次改**整個群組**的媒體（配圖 / QR / 影片）。
 *
 * 為什麼需要
 * ----------
 * 審核台的群組卡片（三平台勾選那張）原本**完全沒有媒體編輯 UI**
 * → Isaac 在群組模式下沒辦法加圖／換圖。
 * → 單篇卡片有「+ 新增配圖 / 從素材庫選 / 上傳影片」，
 *   群組卡片沒有 → 48 筆待處理草稿裡有 29 筆在群組裡 → 全部無法加圖。
 *
 * ⚠️ 三平台本來就是**同一則內容** → 配圖應該一致
 *    → 一次套用到群組內所有平台的主貼（不是只改一個）。
 *
 * 安全語質（與 updateDraft 相同）：
 *   - 只改 status='draft' / 'rejected' 的 job
 *     （已 approved 的不能改 → 否則「實際發出去的」與「核准時看到的」不一致）
 *   - 回覆鏈（reply_to_job_id IS NOT NULL）**不參與**
 *     （自回覆一律是純文字，見 reply-chain.ts）
 *
 * @returns 每個 job 的結果（成功 / 跳過 + 原因）
 */
export async function updateGroupMedia(
  groupId: string,
  input: {
    media_urls?: string[] | null;
    qr_code_url?: string | null;
    media_url?: string | null;
    remove_media_url?: boolean;
  }
): Promise<{
  updated: number;
  skipped: number;
  results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
  }>;
}> {
  await ensurePublishTable();

  const jobs = await listGroupJobs(groupId);
  const results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
  }> = [];
  let updated = 0;
  let skipped = 0;

  for (const job of jobs) {
    // 回覆鏈不參與（自回覆是純文字）
    if (job.reply_to_job_id) {
      skipped += 1;
      continue;
    }
    // 已核准的不改（可能已被 dispatcher 取走）
    if (job.status !== 'draft' && job.status !== 'rejected') {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: `狀態為 ${job.status}，不可編輯`,
      });
      continue;
    }

    try {
      await updateDraft(job.id, input);
      updated += 1;
      results.push({ id: job.id, platform: job.platform, ok: true });
    } catch (e) {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { updated, skipped, results };
}

/**
 * ⭐ 2026-12-29：一次改**整個群組**的貼文文字（三平台文案）。
 *
 * 為什麼需要
 * ----------
 * 審核台的**群組卡片**（三平台勾選那張）原本完全沒有文字編輯 UI
 * → 只有唯讀的 <p>{displayCaption(j.caption)}</p>
 * → 單篇卡片能改文字，群組卡片不能 → Isaac 回報「web 的文字內容不能修改」。
 *
 * 實測：162 筆草稿裡有 117 筆帶 content_group_id（72%）→ 這 72% 都改不了。
 *
 * ⚠️ 群組內各平台的文案**可能不同**
 *   - Threads 用精簡版、Facebook / Instagram 用完整版（內容池的 distribution 機制）
 *   - 或三平台本來就是同一份文案（同一則內容建三筆 job，常見情況）
 *
 * → 所以第二個參數可以給：
 *   - `string` → 一次套用到所有平台的主貼（同一份文案的情況）
 *   - `Record<platform, string>` → 每個平台各自寫入自己的字（文案不同的情況）
 *
 * 安全語質（與 updateGroupMedia / updateDraft 相同）：
 *   - 只改 status='draft' / 'rejected' 的主貼
 *     （已 approved 的不能改 → 否則「實際發出去的」與「核准時看到的」不一致）
 *   - 回覆鏈（reply_to_job_id IS NOT NULL）**不參與**
 *     （自回覆一律是純文字，見 reply-chain.ts）
 *
 * ⚠️ 這裡**不會**發布任何東西 → 改完還是要另外 approve。
 *
 * @param groupId 群組 id
 * @param caption 統一文案（字串）或分平台文案（platform → 文案）
 * @returns 每個 job 的結果（成功 / 跳過 + 原因）
 */
export async function updateGroupCaption(
  groupId: string,
  caption: string | Record<string, string>
): Promise<{
  updated: number;
  skipped: number;
  results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
  }>;
}> {
  await ensurePublishTable();

  const jobs = await listGroupJobs(groupId);
  const results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
  }> = [];
  let updated = 0;
  let skipped = 0;

  for (const job of jobs) {
    // 回覆鏈不參與（自回覆是純文字）
    if (job.reply_to_job_id) {
      skipped += 1;
      continue;
    }
    // 已核准的不改（可能已被 dispatcher 取走）
    if (job.status !== 'draft' && job.status !== 'rejected') {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: `狀態為 ${job.status}，不可編輯`,
      });
      continue;
    }

    // 這個平台要寫入的文字
    // ⚠️ 分平台模式時，若該平台沒有對應的文案 → 跳過（不要誤寫別平台的字）
    let text: string | undefined;
    if (typeof caption === 'string') {
      text = caption;
    } else {
      const v = caption[job.platform];
      if (typeof v === 'string') text = v;
    }
    if (text === undefined) {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: '沒有這個平台的文案，未修改',
      });
      continue;
    }

    try {
      // ⚠️ 傳「乾淨文字」即可 → updateDraft 會自己處理 [TH] marker 的保留／補回
      await updateDraft(job.id, { caption: text });
      updated += 1;
      results.push({ id: job.id, platform: job.platform, ok: true });
    } catch (e) {
      skipped += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { updated, skipped, results };
}

/**
 * ⭐ 2026-12-27：一次核准整個內容群組（勾選的平台）。
 *
 * 為什麼需要
 * ----------
 * Isaac：「不用同一個內容被核准三次」
 * → 原本三平台是三筆獨立 job → 要按三次核准、三次排時間。
 * → 現在勾選哪些平台 → 一次核准那些平台的 job（未勾選的不動）。
 *
 * ⚠️ 安全閘門維持不變：
 *   - 每個 job 都要通過 validateForApproval（IG 沒媒體會被擋）
 *   - 只影響 status='draft' 的 job（已核准的不重複處理）
 *   - 回覆鏈（reply_to_job_id IS NOT NULL）**不參與**群組核准
 *     → 它由主貼核准時連帶處理（見 approveWithReplies）
 *
 * @param groupId  群組 id
 * @param platformIds 要核准的平台（勾選的那些）
 * @param scheduledFor 排定發布時間（三平台同一時間）
 * @returns 核准結果（成功幾筆、跳過幾筆、每筆的原因）
 */
export async function approveGroup(
  groupId: string,
  platformIds: string[],
  scheduledFor?: Date | null
): Promise<{
  approved: number;
  skipped: number;
  results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
    /** ⭐ 2026-12-29：這一筆原本就是什麼狀態（draft/rejected） */
    previousStatus?: string;
    /** ⭐ 2026-12-29：實際寫進 DB 的排定時間（ISO） */
    scheduledFor?: string | null;
  }>;
  /** ⭐ 2026-12-29：本次沒動作、但狀態已是 approved 的主貼 */
  alreadyApproved: Array<{
    id: number;
    platform: string;
    scheduledFor?: string | null;
  }>;
}> {
  await ensurePublishTable();

  const jobs = await listGroupJobs(groupId);
  const wanted = new Set(platformIds);
  const results: Array<{
    id: number;
    platform: string;
    ok: boolean;
    reason?: string;
    /** ⭐ 2026-12-29：這一筆原本就是什麼狀態（draft/rejected/approved…） */
    previousStatus?: string;
    /** ⭐ 2026-12-29：實際寫進 DB 的排定時間（ISO） */
    scheduledFor?: string | null;
  }> = [];
  // ⭐ 2026-12-29：本次「沒有動作」但狀態已是 approved 的主貼
  //   → 獨立清單回報（不放進 results，維持 results 的契約）
  const alreadyApproved: Array<{
    id: number;
    platform: string;
    scheduledFor?: string | null;
  }> = [];
  let approved = 0;
  let skipped = 0;

  // ⭐ 2026-12-27：群組的「最大公因數」限制檢查
  //
  // Isaac：「要注意不同平台的限制，比如字數，媒體等等的」
  //   「以最大公因數來建立」
  //
  // → 一次核准多平台時，內容必須同時滿足**所有勾選平台**的限制
  //   → 取交集（最嚴的那個）：字數取最小、圖片張數上限取最小、媒體需求取聯集
  //
  // ⚠️ 這是整組層級的檢查（在核准任何一筆之前先做）
  //    → 不會出現「Threads 過了、IG 沒過」這種半成功的狀態。
  const targetJobs = jobs.filter(
    (j) =>
      !j.reply_to_job_id &&
      wanted.has(j.platform) &&
      (j.status === 'draft' || j.status === 'rejected')
  );

  if (targetJobs.length > 0) {
    const platforms = Array.from(
      new Set(targetJobs.map((j) => j.platform as SocialPlatform))
    ) as SocialPlatform[];

    // 用群組內「最長的 caption」和「最多的媒體」來檢查
    // → 因為三平台的文案可能不同（FB/IG 用簡短版），但要保證都能發
    const longestCaption = targetJobs.reduce(
      (longest, j) =>
        (j.caption ?? '').length > (longest.caption ?? '').length ? j : longest,
      targetJobs[0]
    );
    // ⭐ 2026-12-28：媒體數量要**含 QR Code**（QR 是最後一張圖，真的會發出去）
    //    舊版只看 media_urls → 實際會發 3 張但檢查只算 2 張
    //    → 差 1 張可能剛好超上限（Threads/IG 上限 20、FB 10）
    //    → 會在發布時被 Meta 拒絕。
    //
    // ⭐ 2027-01-02：**影片也要算進去**（media_url 放的是影片本體）。
    //    舊版完全沒算影片 → 一則「只有影片、沒有配圖」的草稿
    //    在勾選 IG 時會被「需要媒體」擋掉（media_urls 是空的）→ 核准不了。
    const mostMedia = targetJobs.reduce((most, j) => {
      const jCount = (j.media_urls?.length ?? 0) + (j.qr_code_url ? 1 : 0);
      const mCount =
        (most.media_urls?.length ?? 0) + (most.qr_code_url ? 1 : 0);
      return jCount > mCount ? j : most;
    }, targetJobs[0]);

    // 群組裡「有影片」的那一筆（取第一個有影片的 job）
    const videoJob = targetJobs.find(
      (j) => !!j.media_url && !j.media_urls?.length
    );

    const check = checkGroupConstraints(
      stripDraftMarker(longestCaption.caption ?? ''),
      [
        ...(mostMedia.media_urls ?? []),
        ...(mostMedia.qr_code_url ? [mostMedia.qr_code_url] : []),
        // ⭐ 影片算一個媒體 → IG 的「必須有媒體」檢查才不會誤擋影片草稿
        ...(videoJob?.media_url ? [videoJob.media_url] : []),
      ],
      platforms
    );

    if (!check.ok) {
      // 整組不通過 → 一筆都不核准（並回報是哪個平台的要求最嚴）
      for (const j of targetJobs) {
        results.push({
          id: j.id,
          platform: j.platform,
          ok: false,
          reason: check.reason,
        });
      }
      return { approved: 0, skipped: targetJobs.length, results, alreadyApproved };
    }
  }

  for (const job of jobs) {
    // 回覆鏈不參與群組核准 → 由主貼連帶處理
    if (job.reply_to_job_id) {
      continue;
    }
    // 沒勾選的平台 → 不動
    if (!wanted.has(job.platform)) {
      skipped += 1;
      continue;
    }
    // ⭐ 2026-12-29：已核准的**要明確回報**，不能靜靜跳過
    //   實測事故：Isaac 按「一次核准三平台」→ 畫面顯示「已核准 0 則」
    //   但 DB 裡三筆都已經是 approved（是他上一輪就核准過了）
    //   → 「0 則」讓人以為失敗了，其實是「這批早就核准好了」
    //
    // ⚠️ 契約：**已核准的不放進 results**
    //   results 的語意是「這次有處理的主貼（成功或真的失敗）」
    //   （既有測試 group-approve-and-soft-delete.test.ts 會驗證
    //     "已核准的那筆不該出現在 failed 清單"）
    //   → 「早就核准」改用獨立的 alreadyApproved 清單回報
    if (job.status !== 'draft' && job.status !== 'rejected') {
      skipped += 1;
      if (job.status === 'approved') {
        alreadyApproved.push({
          id: job.id,
          platform: job.platform,
          scheduledFor: job.scheduled_for ?? null,
        });
      }
      continue;
    }

    const check = validateForApproval(job, scheduledFor);
    if (!check.ok) {
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        previousStatus: job.status,
        reason: check.reason,
      });
      skipped += 1;
      continue;
    }

    try {
      const updated = await approve(job.id, scheduledFor);
      approved += 1;
      results.push({
        id: job.id,
        platform: job.platform,
        ok: true,
        previousStatus: job.status,
        scheduledFor: updated.scheduled_for ?? null,
      });
    } catch (e) {
      results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        previousStatus: job.status,
        reason: e instanceof Error ? e.message : String(e),
      });
      skipped += 1;
    }
  }

  return { approved, skipped, results, alreadyApproved };
}

/**
 * ⭐ 2026-12-27：把某個平台的 job 從群組移出（取消勾選 → 不發那個平台）。
 *
 * 為什麼是「移出群組」而不是「刪除」
 * --------------------------------------
 * - 紅線：不 DELETE（審計軌跡保留）
 * - 移出後 status 仍可保留 → Isaac 之後想加回來時改回 group id 即可
 * - 群組核准時「沒勾選的平台 → 不動」→ 移出的 job 也不會被核准
 */
export async function detachFromGroup(
  id: number
): Promise<PublishJob | null> {
  await ensurePublishTable();
  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET content_group_id = NULL, updated_at = NOW()
      WHERE id = $1
        AND reply_to_job_id IS NULL
      RETURNING ${JOB_COLUMNS}`,
    [id]
  );
  return rows.length ? normalizeJob(rows[0]) : null;
}

/**
 * ⭐ 2026-12-27：改排定時間（不重新核准）。
 *
 * 為什麼需要：
 *   原本只有 approve() 能設定 scheduled_for → 已核准的貼文**排定後**就不能再改。
 *   但實際運作常常是「核准了，後來發現時間要調」→ 需要一條改時間的路徑。
 *
 * ⚠️ 安全規則：
 *   - 只接受 draft / rejected / approved
 *     （publishing / published 一律拒絕 —— 那可能已經送出去了）
 *   - 新時間**不得早於當下**（否則會立刻被 dispatcher 取走，
 *     等於繞過人工覆核的節奏控制）
 *   - 違反時直接丟錯，不做靜默修正
 *
 * ⚠️ 對回覆（reply）不適用：
 *   回覆的時間是「主貼發布時間 + reply_after_seconds」算出來的，
 *   不是自己排的 → 改它沒意義（真正要改的是主貼或 delay）。
 */
export async function reschedule(
  id: number,
  scheduledFor: Date | null
): Promise<PublishJob> {
  await ensurePublishTable();

  if (scheduledFor != null) {
    if (!(scheduledFor instanceof Date) || Number.isNaN(scheduledFor.getTime())) {
      throw new Error('排定時間格式無效');
    }
    if (scheduledFor.getTime() < Date.now() - 1000) {
      throw new Error('排定時間不得早於當下');
    }
    // 🔴 2026-12-29：同樣要擋「未來太遠」的垃圾值（見 approve() 的說明）
    const guard = validateScheduledFor(scheduledFor);
    if (!guard.ok) {
      throw new Error(guard.reason ?? '排定時間不合理');
    }
  }

  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET scheduled_for = $2, updated_at = NOW()
      WHERE id = $1
        AND status IN ('draft', 'rejected', 'approved')
        AND reply_to_job_id IS NULL
      RETURNING ${JOB_COLUMNS}`,
    [id, scheduledFor ? scheduledFor.toISOString() : null]
  );
  if (rows.length === 0) {
    throw new Error(
      `無法改時間：job ${id} 不存在、狀態不可改、或它是回覆（回覆時間由主貼決定）`
    );
  }
  return normalizeJob(rows[0]);
}

/**
 * 核准前的檢查 —— 內容能不能被核准?
 *
 * 規則:
 * - caption 與 media_url 皆空白 → 不可核准(沒有東西可發)
 * - 平台需要媒體但沒有媒體 → 不可核准
 * - scheduled_for 在過去 → 不可核准
 *
 * 回傳 { ok, reason? }。ok=false 時 reason 說明原因。
 */
export function validateForApproval(
  job: Pick<
    PublishJob,
    'platform' | 'caption' | 'media_url' | 'media_path'
  > &
    Partial<Pick<PublishJob, 'media_urls' | 'qr_code_url'>>,
  scheduledFor?: Date | null
): { ok: boolean; reason?: string } {
  // ⚠️ 2026-12-29 修正：**必須先剝掉排程 marker 再判斷有沒有文字。**
  //
  //   原本寫 `!!(job.caption ?? '').trim()` → 對 caption = '[TH] ' 會回傳 true
  //   （因為 '[TH] '.trim() = '[TH]' 不是空字串）
  //   → 一則「貼文文字已經被清空、只剩 marker」的草稿會被當成**有文字**
  //   → validateForApproval 放行 → 發出去的是一則空白貼文。
  //
  //   實測：把 '[TH] 原本的文字' 清空後，DB 裡存的是 '[TH] '（marker 保留）
  //   → 必須用 stripDraftMarker() 判斷才對。
  const hasCaption = !!stripDraftMarker(job.caption ?? '').trim();
  // ⚠️ 2026-12-26：媒體要看三個地方，不是只看 media_url。
  //   media_urls 是「最終輪播順序」的單一事實來源（createDraft / updateDraft
  //   都用它），有些草稿只填 media_urls 而 media_url 沒同步到 → 誤判「沒媒體」。
  //
  // ⭐ 2026-12-28：qr_code_url 也要算（QR 本身就是一張圖 → 真的會發出去）
  //   → 只有 qr_code_url 的草稿不該被判定為「沒媒體」。
  const hasMedia = !!(
    job.media_url ||
    job.media_path ||
    (job.media_urls && job.media_urls.length > 0) ||
    job.qr_code_url
  );

  if (!hasCaption && !hasMedia) {
    return { ok: false, reason: '內容為空（caption 與 media 皆無），無可發布' };
  }

  if (job.platform === 'instagram' && !hasMedia) {
    return { ok: false, reason: 'Instagram 貼文需要媒體（media_url 或 media_urls）' };
  }

  // ⭐ 2026-12-26：Facebook 現在有兩條路
  //
  //   有影片 → Reel（需要影片）
  //   沒影片 → 圖文貼文（/feed，純文字也可以）
  //
  // Isaac 要求把 #1254~#1259 的影片移除 → 它們變成圖文貼文，
  // 純文字是合法的 → **不該再被擋**。
  //
  // ⚠️ 但「有影片卻壞掉」的情況要擋：影片網址在但檔案不見了 → 發布會失敗。
  const hasVideo =
    /\.(mp4|mov|m4v|webm)(\?|$)/i.test(job.media_url ?? '') ||
    /\.(mp4|mov|m4v|webm)(\?|$)/i.test(job.media_path ?? '');
  if (job.platform === 'facebook' && hasVideo && !hasMedia) {
    return { ok: false, reason: 'Facebook Reel 貼文需要影片（media_path 或 media_url）' };
  }

  if (scheduledFor != null) {
    if (!(scheduledFor instanceof Date) || Number.isNaN(scheduledFor.getTime())) {
      return { ok: false, reason: '排定時間格式無效' };
    }
    if (scheduledFor.getTime() < Date.now() - 1000) {
      return { ok: false, reason: '排定時間不得早於當下' };
    }
    // 🔴 2026-12-29：加「未來時間上限」檢查
    //   實測事故（2026-12-29）：Chrome 的 datetime-local 輸入框把「2027/1/1 08:30」
    //   整串吃進年份段 → 值變成 0711-02-02 → 核准時被寫成 2028-02-01
    //   → 原本只擋「早於當下」→ 垃圾值靜默進正式庫 → 貼文排到兩年後永不發
    //   這裡是**群組核准**真正走的那條路徑（approveGroup → validateForApproval）
    const guard = validateScheduledFor(scheduledFor);
    if (!guard.ok) {
      return { ok: false, reason: guard.reason ?? '排定時間不合理' };
    }
  }

  return { ok: true };
}

/**
 * ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
 *
 * 為什麼需要
 * ------------
 * 原本只有 `reject()`（退回）→ 退回後的草稿還是 `status='rejected'`，
 *   審核台的 API 只回 draft + approved → **被退回的貼文從畫面上消失，
 *   Isaac 就再也找不到了**（想改內容重排都不行）。
 *
 * → 需要一個「從佇列移除」的動作。
 *
 * ⚠️ 甘田紅線：**只 UPDATE，永不 DELETE**
 *    → 這裡把狀態改成 `deleted` + 寫 `last_error`（原因），
 *      資料本體（caption / media / 簽章）完整保留 → 稽核軌跡完整。
 *
 * ⚠️ 哪些可以刪
 *    - draft / rejected / needs_review → 可刪（還沒真的送出去）
 *    - approved → **可刪**（= 取消排程 + 軟關閉）
 *      行事曆上顯示的就是這些 → 一定要能個別刪
 *      （dispatcher 只撈 status='approved' → 改成 deleted 就不會被送出）
 *    - publishing / published → **不可刪**
 *      （publishing = dispatcher 正在送、published = 已經發出去的歷史）
 *
 * @returns 成功 / 失敗 + 原因
 */
export async function softDeleteJob(
  id: number,
  reason?: string
): Promise<{ ok: boolean; id: number; reason?: string }> {
  await ensurePublishTable();

  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'deleted',
            scheduled_for = NULL,
            approved_at = NULL,
            last_error = $2,
            retryable = FALSE,
            updated_at = NOW()
      WHERE id = $1
        AND status IN ('draft', 'rejected', 'needs_review', 'approved')
      RETURNING id`,
    [id, reason ? reason.slice(0, 500) : '後台手動刪除']
  );

  if (rows.length === 0) {
    // 查一下它現在是什麼狀態 → 回清楚的錯誤
    const { rows: cur } = await pool.query(
      `SELECT status FROM social_publish_jobs WHERE id = $1`,
      [id]
    );
    if (cur.length === 0) {
      return { ok: false, id, reason: `找不到 job ${id}` };
    }
    return {
      ok: false,
      id,
      reason: `無法刪除：#${id} 狀態為 ${cur[0].status}（發布中／已發布的貼文不可刪除）`,
    };
  }

  return { ok: true, id };
}

/**
 * ⭐ 2026-12-28：退回草稿。只接受 draft / approved。
 *
 * reason 會寫進 last_error,方便人工知道為什麼被退回。
 */
export async function reject(id: number, reason?: string): Promise<PublishJob> {
  await ensurePublishTable();
  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'rejected', updated_at = NOW(),
            last_error = $2,
            retryable = FALSE
      WHERE id = $1 AND status IN ('draft', 'approved')
      RETURNING ${JOB_COLUMNS}`,
    [id, reason ? reason.slice(0, 500) : null]
  );
  if (rows.length === 0) {
    throw new Error(`無法退回:job ${id} 不存在或狀態不為 draft/approved`);
  }
  return normalizeJob(rows[0]);
}

/**
 * ⭐ 2026-12-26：審核台「編輯後再核准」用的草稿更新。
 *
 * 只允許改**尚未核准**的草稿（status 為 draft / rejected）。
 * approved / publishing / published 一律拒絕 ——
 * 已核准的內容可能已被 dispatcher 取走，此時改內容會造成「實際發出去的」與
 * 「核准時看到的」不一致，等於繞過人工覆核。
 */
export interface UpdateDraftInput {
  /** 新的貼文文字。給 null 代表不改。 */
  caption?: string | null;
  /** 新的配圖清單（順序 = 輪播順序）。給 null 代表不改。 */
  media_urls?: string[] | null;
  /** 新的賣場 QR Code 圖。給 null 代表不改。 */
  qr_code_url?: string | null;
  /** 新的單圖 media_url（相容舊欄位）。給 null 代表不改。 */
  media_url?: string | null;
  /**
   * ⭐ 2026-12-26：明確要求移除媒體（影片）。
   *
   * 為什麼需要這個旗標：
   *   影片草稿的 media_urls 本來就是空的（影片不當配圖），
   *   所以「同步 media_url = media_urls[0]」這條規則對影片草稿會把
   *   **影片本身清掉** → 貼文發不出去。
   *   → 預設行為改成「影片時不動 media_url」（保護）。
   *
   *   但 Isaac 要求審核台能「刪除影片」→ 需要一條**明確**的路徑。
   *   這個旗標就是那條路徑：只在使用者按下「刪除影片」時才傳 true。
   *
   * ⚠️ 設為 true 會把 media_url 清成 null → 該草稿變成純文字貼文。
   */
  remove_media_url?: boolean;
}

/**
 * 排程冪等 marker（內部標記，不是貼文內容）的剝除邏輯。
 *
 * ⭐ 2026-12-29：實作搬到 `caption.ts`（單一事實來源）。
 *    這裡保留轉呼叫 + re-export，避免其他檔案的 import 全部要改。
 *
 * ⚠️ marker 的意義（scripts/threads-daily-schedule.ts 靠它做冪等）：
 *    `caption.startsWith('[TH]')` → 編輯時**不能**把它弄掉，
 *    否則排程隔天會重複建立草稿。
 *    但它也**絕不能**出現在對外的貼文文字中 → dispatcher 層會剝掉它。
 */
export { DRAFT_MARKER, stripDraftMarker } from './caption';

/**
 * 這個網址是不是影片（不是圖片）。
 *
 * ⚠️ Isaac 的要求：「如果是影片就不要用」→ 影片不能當配圖。
 *    影片草稿（Facebook 短影音）的媒體本身就是影片，
 *    把它當「配圖」會讓 `<img>` 永遠載不進（畫面留空白）。
 *
 * ⭐ 2026-12-28：實作搬到 `media-kind.ts`（單一事實來源）。
 *    這裡保留轉呼叫，避免其他檔案的 import 全部要改。
 */
export function isVideoUrl(url: string | null | undefined): boolean {
  return isVideoAssetUrl(url);
}

/**
 * 更新草稿內容。
 *
 * ⚠️ 與 approve() 相同的安全語質：只接受 draft / rejected。
 *    已 approved 的草稿**不能**再改 —— 那可能已經被送出去了。
 *
 * ⭐ marker 規則在**這一層**處理（不是靠呼叫端記得）：
 *    傳進來的 caption 一律視為「乾淨貼文文字」，
 *    原本有 marker 就補回去、原本沒有就不加。
 *    → 前端傳整份 caption 或乾淨文字都不會重複疊加 marker。
 */
export async function updateDraft(
  id: number,
  input: UpdateDraftInput
): Promise<PublishJob> {
  await ensurePublishTable();

  const sets: string[] = [];
  const params: unknown[] = [id];
  let next = 2;

  /**
   * ⭐ 2026-12-28：同一欄位只能賦值**一次**。
   *
   * 🔴 實測 bug：Postgres 對同一欄位賦值兩次會直接報錯
   *    `ERROR: multiple assignments to same column "media_url"` → **整個儲存失敗**。
   *
   *    觸發路徑：把「圖片草稿」改成影片時，前端會同時送
   *      media_urls: []（圖片清單清空）
   *      media_url: '<影片網址>'（換成影片）
   *    → updateDraft 會 push media_url 兩次（一次 null、一次影片網址）
   *    → 整個 PATCH 失敗 → Isaac 換不了影片。
   *
   * → 用 `colValues` map：**後來的覆蓋先前的**，只輸出一個欄位。
   */
  const colValues = new Map<string, unknown>();

  const push = (col: string, value: unknown) => {
    // 同欄位重複賦值 → 後者覆蓋前者（而不是產生兩段 SQL）
    colValues.set(col, value);
  };
  // 現況（判斷 marker 與媒體型別都要用）
  const current = await getJob(id);
  if (!current) throw new Error(`job ${id} 不存在`);

  if (input.caption !== undefined && input.caption !== null) {
    // 原本有沒有 marker
    const hadMarker = (current.caption ?? '').startsWith(DRAFT_MARKER);
    const clean = stripDraftMarker(input.caption);
    push(
      'caption',
      hadMarker ? `${DRAFT_MARKER} ${clean}` : clean
    );
  }

  if (input.media_urls !== undefined && input.media_urls !== null) {
    push('media_urls', JSON.stringify(input.media_urls));

    // 同步單圖欄位（相容舊邏輯 / 單圖貼文）
    //
    // ⚠️ 影片草稿的 media_urls 本來就是空的（影片不是配圖），
    //    這時**不能**把 media_url 清成 null → 會把影片本身刪掉。
    //
    // ⭐ 2026-12-28 修正：判斷「原本是影片」不能只看**副檔名**。
    //    素材走 `/api/social/media/<id>`（沒有副檔名）→ 影片也會被誤判成圖片
    //    → 這裡會把 media_url 清成 null → **影片被刪掉**。
    //    → 改用 `isVideoAssetUrl()`（看 /api/social/media/ 路徑 + 副檔名兩種來源）。
    const originalIsVideo = isVideoAssetUrl(current?.media_url);
    if (!originalIsVideo) {
      const first = input.media_urls.find(
        (u): u is string => typeof u === 'string' && u.trim() !== ''
      );
      push('media_url', first ?? null);
    }
  }

  // ⭐ 2026-12-28 修正（Bug F）：`qr_code_url` 允許傳 null（= 刪除 QR）。
  //
  //    原本寫 `input.qr_code_url !== undefined && input.qr_code_url !== null`
  //    → 傳 null 會被**整段跳過** → 審核台的「刪除 QR」按鈕永遠沒作用。
  if (input.qr_code_url !== undefined) {
    push('qr_code_url', input.qr_code_url);
  }

  if (input.media_url !== undefined && input.media_url !== null) {
    push('media_url', input.media_url);
  }
  // ⭐ 2026-12-26：明確要求移除影片（審核台的「刪除影片」按鈕）。
  //    只有這裡才會把 media_url 清成 null。
  //    順序上放在最後 → 若同時有 media_url 與 remove_media_url，
  //    刪除優先（使用者明確按了刪除）。
  if (input.remove_media_url === true) {
    push('media_url', null);
  }

  if (colValues.size === 0) {
    // 沒有要改的欄位 → 原樣回傳（不做多餘寫入）
    const job = await getJob(id);
    if (!job) throw new Error(`job ${id} 不存在`);
    return job;
  }

  // 把 colValues 轉成 SET 子句（每個欄位只出現一次）
  // ⚠️ 用共用的 buildUpdateAssignments → 同欄位重複賦值只會有一個
  for (const [col, value] of colValues) {
    sets.push(`${col} = $${next}`);
    params.push(value);
    next += 1;
  }
  sets.push('updated_at = NOW()');

  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET ${sets.join(', ')}
      WHERE id = $1 AND status IN ('draft', 'rejected')
      RETURNING ${JOB_COLUMNS}`,
    params
  );

  if (rows.length === 0) {
    throw new Error(
      `無法編輯:job ${id} 不存在或狀態不可編輯（只有 draft / rejected 可以改）`
    );
  }
  return normalizeJob(rows[0]);
}

/** 列出佇列(可依狀態過濾)。 */
export async function listJobs(
  status?: PublishStatus,
  limit = 100
): Promise<PublishJob[]> {
  await ensurePublishTable();
  const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const { rows } = status
    ? await pool.query(
        `SELECT ${JOB_COLUMNS} FROM social_publish_jobs
          WHERE status = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [status, capped]
      )
    : await pool.query(
        `SELECT ${JOB_COLUMNS} FROM social_publish_jobs
          ORDER BY created_at DESC
          LIMIT $1`,
        [capped]
      );
  return rows.map((r) => normalizeJob(r));
}

/** 取單一 job。 */
export async function getJob(id: number): Promise<PublishJob | null> {
  await ensurePublishTable();
  const { rows } = await pool.query(
    `SELECT ${JOB_COLUMNS} FROM social_publish_jobs WHERE id = $1`,
    [id]
  );
  return rows.length ? normalizeJob(rows[0]) : null;
}

/**
 * 取件:approved → publishing。
 *
 * 只挑 status='approved' 且 attempts < max_attempts 的,
 * 用 FOR UPDATE SKIP LOCKED 避免多個 dispatcher 同時取到同一筆。
 *
 * ⚠️ 這裡是整個系統最重要的一行 —— draft 不在 WHERE 條件內,
 *    所以未經人工核准的內容絕不會被送出。
 */
export async function claimDue(
  limit = 5,
  platforms?: SocialPlatform[],
  /**
   * 只取 target_account_id 符合此前綴的 job。
   *
   * 測試隔離用:多個測試檔會對同一張表跑 claimDue(全域取件),
   * 用 target_account_id 前綴就能各自只拿到自己的 job,互不干擾。
   */
  targetPrefix?: string,
  /**
   * ⭐ 2026-12-26：明確的 id 白名單。
   *
   * 為什麼需要：有些測試案例要模擬「job 沒有 target_account_id」
   * （target = 空字串），但空字串沒辦法用 targetPrefix 過濾
   * （前綴比對抓不到它）→ 只能做全域取件。
   *
   * ⚠️ 全域取件會**撈走正式站已核准排程的貼文** → 隱性地雷。
   * → 用這參數把取件範圍鎖死在指定 id，零風險。
   */
  onlyIds?: number[]
): Promise<PublishJob[]> {
  await ensurePublishTable();
  const capped = Math.min(Math.max(Number(limit) || 5, 1), 100);

  // 平台過濾要在 SQL 層做,不能取回來再篩。
  //
  // 原因:claimDue 是「全域取件」(FOR UPDATE SKIP LOCKED)。若先取回再篩,
  // 會把不符合平台的 job 也標成 'publishing',造成:
  //  1. 那些 job 被別的 dispatch 批次鎖住,無法被正確處理
  //  2. 測試之間互相搶 job(同一張表被多個測試檔操作)
  const platformFilter =
    platforms && platforms.length > 0 ? new Set(platforms) : null;

  // 組出 WHERE 子句與參數清單。
  // 平台白名單與 target 前綴都必須以參數展開,不能字串拼接。
  const conditions: string[] = [
    `j.status = 'approved'`,
    `j.attempts < j.max_attempts`,
    // 定時發布：只取排程時間已到的 job。
    // 沒有這行的話，核准後會立刻發布，「排程」形同虛設。
    // scheduled_for 為 NULL 的（沒有指定時間）視為立即可發。
    `(j.scheduled_for IS NULL OR j.scheduled_for <= NOW())`,
    // ⚠️ 2026-12-26：延遲回覆（reply_after_seconds）不能用 scheduled_for 判斷。
    //    回覆的「該發時間」= **主貼發布時間** + delay。
    //    主貼還沒發布 → 這筆回覆不能發（沒有 reply_to_id 可用）。
    //    → 排除掉主貼尚未 published 的回覆。
    //
    // ⚠️ 關鍵：reply_after_seconds 一定要寫成 `j.reply_after_seconds`。
    //    不加前綴時 Postgres 會把它解析成**內層**表的欄位
    //    （parent 的 reply_after_seconds 是 NULL）→ 整個條件變 NULL → 永遠不成立。
    //
    // ⭐ 2026-12-27：主貼是「立刻回覆」的情況（reply_after_seconds = 0）
    //    → 它根本不會出現在這裡：claimImmediateReplies() 在主貼發布後直接取走。
    //    這裡只處理「15 分鐘後那則」。
    `
      j.reply_after_seconds IS NULL
      OR (
        j.reply_to_job_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM social_publish_jobs parent
           WHERE parent.id = j.reply_to_job_id
             AND parent.status = 'published'
             AND parent.published_at IS NOT NULL
             AND parent.published_at
                 + make_interval(secs => j.reply_after_seconds) <= NOW()
        )
      )
    `,
  ];
  const params: unknown[] = [];
  let nextParam = 2; // $1 一律是 limit

  if (platformFilter) {
    const names = [...platformFilter];
    const placeholders = names.map((_, i) => `$${nextParam + i}`).join(', ');
    conditions.push(`j.platform IN (${placeholders})`);
    params.push(...names);
    nextParam += names.length;
  }

  if (targetPrefix !== undefined) {
    conditions.push(`j.target_account_id LIKE $${nextParam}`);
    params.push(`${targetPrefix}%`);
    nextParam += 1;
  }

  // ⭐ 2026-12-26：id 白名單（測試隔離用）
  // 放在 targetPrefix 之後 → 兩者都給時是 AND（最嚴格）。
  if (onlyIds !== undefined && onlyIds.length > 0) {
    const placeholders = onlyIds.map((_, i) => `$${nextParam + i}`).join(', ');
    conditions.push(`j.id IN (${placeholders})`);
    params.push(...onlyIds);
    nextParam += onlyIds.length;
  }

  // ⚠️⚠️⚠️ 2026-12-27 修掉的 production bug：LIMIT 被忽略 → limit 從來沒生效過
  //
  // 症狀：`dispatchPublishes({ limit: 1 })` 會處理**全部** approved 的 job
  //       （實測 3 筆），測試「limit 參數生效」失敗（expected 1, received 3）。
  //
  // 根因（Postgres 的 semi-join 拍平）：
  //   UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)
  //   → Postgres 把 `IN (SELECT)` 拍平成 semi-join → **子查詢的 LIMIT 被丟掉**
  //   → 結果是所有符合條件的列都被更新（不只 n 筆）
  //
  // psql 直接驗證（三筆 approved）：
  //   E) UPDATE + id IN (SELECT ... LIMIT 1 FOR UPDATE SKIP LOCKED) → UPDATE 3 ❌
  //   F) WITH picked AS (SELECT ... LIMIT 1 ...) UPDATE + id IN (SELECT id FROM picked)
  //      → UPDATE 1 ✅
  //
  // 修法：先用 CTE 把要取的 id **具體化**（Postgres 對含 FOR UPDATE 的 CTE
  //       會自動 MATERIALIZED；我們顯式寫 MATERIALIZED 讓意圖清楚、不靠版本行為），
  //       再拿那批 id 去 UPDATE。
  const SQL_TEXT = `
    WITH picked AS MATERIALIZED (
      SELECT j.id FROM social_publish_jobs j
       WHERE ${conditions.join(' AND ')}
       ORDER BY j.created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
    )
    UPDATE social_publish_jobs
       SET status = 'publishing', attempts = attempts + 1, updated_at = NOW()
     WHERE status = 'approved'
       AND id IN (SELECT id FROM picked)
    RETURNING ${JOB_COLUMNS}`;

  const { rows } = await pool.query(SQL_TEXT, [capped, ...params]);
  return rows.map((r) => normalizeJob(r));
}

/**
 * ⭐ 2026-12-27：取走「立刻要發的回覆」。
 *
 * 為什麼需要另一個 claim 函式
 * --------------------------
 * `claimDue()` 是在**同一個 SQL 查詢**裡篩出主貼與回覆的，而回覆的条件是
 * 「主貼已經 published 且 published_at + delay <= NOW()」。
 * → 同一批次裡，主貼這時還是 'approved'（還沒發）→ 回覆選不到。
 * → 回覆只能等**下一輪** dispatcher（cron 每 15 分鐘）→ 「馬上」變成 15 分鐘。
 *
 * → 所以「立刻」的那則回覆改由 dispatcher 在**主貼發布成功之後**直接取件並發出，
 *    同一個 process 裡接著送 → 真的馬上。
 *
 * 只取 afterSeconds = 0 的那一則（15 分鐘那則走正常排程）。
 */
export async function claimImmediateReplies(
  parentJobId: number
): Promise<PublishJob[]> {
  await ensurePublishTable();

  const { rows } = await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'publishing', attempts = attempts + 1, updated_at = NOW()
      WHERE status = 'approved'
        AND attempts < max_attempts
        AND reply_to_job_id = $1
        AND reply_after_seconds = 0
      RETURNING ${JOB_COLUMNS}`,
    [parentJobId]
  );
  return rows.map((r) => normalizeJob(r));
}

/** 發布成功:記 content_id / permalink / 發布時間。 */
export async function markPublished(
  id: number,
  contentId: string | null,
  permalink: string | null
): Promise<void> {
  await ensurePublishTable();
  // ⚠️ 2026-12-27：加上 `status = 'publishing'` 條件（樂觀鎖）。
  //
  // 事故：#3969 / #3970 的 attempts 累積到 47，status 在
  // needs_review 與 approved 之間反覆被切換 → 每 15 分鐘被撈一次。
  //
  // 根因是「lost update」：markPublished / setNeedsReview / markFailed
  // 原本都只有 `WHERE id = $1`，任何晚到的更新都會覆蓋前一個結果。
  // 兩支 dispatcher（goodland-main + secretary）跑同一個佇列時，
  // 一個設 needs_review、另一個設 published，誰後到誰贏 →
  // 狀態在兩個值之間來回跳 → attempts 無限累加。
  //
  // 修法：狀態只能從 'publishing' 轉出。
  //   claimDue 是唯一把 status 設成 'publishing' 的地方，
  //   所以「我手上的這筆還在 publishing」= 沒有人搶先處理完它。
  await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'published', content_id = $2, permalink = $3,
            published_at = NOW(), updated_at = NOW(),
            last_error = NULL, retryable = NULL
      WHERE id = $1 AND status = 'publishing'`,
    [id, contentId, permalink]
  );
}

/**
 * 發布失敗。
 *
 * - 可重試 且 還沒達到重試上限 → 退回 'approved',等下次 dispatch 再取
 * - 否則(不可重試 / 達上限)→ 'needs_review',交人工處理
 *
 * ⭐ 2026-12-27：加上「相同錯誤指紋」熔斷。
 *
 * 事故背景：#3969 / #3970（Threads 回覆鏈）的 attempts 累積到 118 / 116，
 * 但 max_attempts 原本比較大 → 每 15 分鐘的 dispatcher 就重試一次，
 * 每次錯誤訊息**完全相同**（reply_to_id 串文失敗）。
 *
 * 問題在於「重試」對這類錯誤有意義嗎？
 *   - 網路錯誤 → 有意義（重試可能成功）
 *   - 權限不足 → 沒意義，但 retryable 已經是 false
 *   - **內容/串文邏輯錯誤 → 完全沒意義**，重試 100 次結果一樣
 *
 * 所以：用錯誤訊息的指紋（正規化後取雜湊）記錄「這個錯誤已經試過幾次」，
 * 同一個指紋連續失敗到門檻 → 直接 needs_review，不再消耗重試額度。
 *
 * ⚠️ 門檻不能太高：真正的網路斷線通常一兩次就恢復。
 *    預設 3 次（同一個錯誤連續 3 次 → 停）。
 */
const ERROR_FINGERPRINT_THRESHOLD = 3;

/** 把錯誤訊息正規化成指紋：去掉時間戳、數字等易變部分。 */
export function errorFingerprint(error: string): string {
  return error
    .replace(/\d{4}-\d{2}-\d{2}[T ]?[\d:.]*Z?/g, '<ts>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** 錯誤指紋存進 VARCHAR(64) → 取雜湊。 */
export function fingerprintHash(error: string): string {
  // 不用 crypto（避免在純邏輯測試裡拉進 node 依賴）：
  // FNV-1a 32-bit + 長度 → 夠用來判斷「是不是同一個錯誤」
  const s = errorFingerprint(error);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}-${s.length}`;
}

export async function markFailed(
  id: number,
  error: string,
  retryable: boolean,
  maxAttempts?: number
): Promise<void> {
  await ensurePublishTable();
  const message = error.slice(0, 500);

  if (retryable) {
    const fp = fingerprintHash(message);

    // 讀上一個錯誤的指紋 + 連續失敗計數
    const { rows } = await pool.query(
      `SELECT last_error_fingerprint, consecutive_failures
         FROM social_publish_jobs WHERE id = $1`,
      [id]
    );
    const prevFp = rows[0]?.last_error_fingerprint as string | null | undefined;
    const prevCount = Number(rows[0]?.consecutive_failures ?? 0);

    // 同一個錯誤連續失敗 → 次數 +1；換了錯誤 → 重新從 1 開始算
    const consecutive = prevFp === fp ? prevCount + 1 : 1;

    if (consecutive >= ERROR_FINGERPRINT_THRESHOLD) {
      // 同一個錯誤連續 3 次 → 熔斷，交人工，不再消耗重試額度
      await pool.query(
        `UPDATE social_publish_jobs
            SET status = 'needs_review',
                last_error = $2,
                retryable = FALSE,
                consecutive_failures = $3,
                last_error_fingerprint = $4,
                updated_at = NOW()
          WHERE id = $1 AND status = 'publishing'`,
        [
          id,
          `同一錯誤連續失敗 ${consecutive} 次（熔斷）：${message}`,
          consecutive,
          fp,
        ]
      );
      return;
    }

    // 還沒到門檻 → 記錄指紋與次數，然後照原本的邏輯決定要不要退回 approved
    await pool.query(
      `UPDATE social_publish_jobs
          SET consecutive_failures = $2,
              last_error_fingerprint = $3,
              updated_at = NOW()
        WHERE id = $1 AND status = 'publishing'`,
      [id, consecutive, fp]
    );
  } else {
    // 不可重試 → 次數歸零（下次失敗是新的起點）
    await pool.query(
      `UPDATE social_publish_jobs
          SET consecutive_failures = 0,
              last_error_fingerprint = NULL,
              updated_at = NOW()
        WHERE id = $1 AND status = 'publishing'`,
      [id]
    );
  }

  await pool.query(
    `UPDATE social_publish_jobs
        SET status = CASE
              WHEN $3 AND attempts < COALESCE($4, max_attempts) THEN 'approved'
              ELSE 'needs_review'
            END,
            last_error = $2,
            retryable = $3,
            updated_at = NOW()
      WHERE id = $1 AND status = 'publishing'`,
    [id, message, retryable, maxAttempts ?? null]
  );
}

/** 直接標為需人工處理。 */
export async function setNeedsReview(id: number, error: string): Promise<void> {
  await ensurePublishTable();
  // ⚠️ 2026-12-27：同 markPublished —— 狀態只能從 'publishing' 轉出。
  // 沒有這個條件時，late-arriving 的更新會覆蓋別人已經寫好的狀態
  // （lost update）→ status 在 approved / needs_review 之間來回跳。
  await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'needs_review', last_error = $2, updated_at = NOW()
      WHERE id = $1 AND status = 'publishing'`,
    [id, error.slice(0, 500)]
  );
}

/** 統計佇列數量(可依狀態)。 */
export async function queueSize(status?: PublishStatus): Promise<number> {
  await ensurePublishTable();
  const { rows } = status
    ? await pool.query(
        `SELECT count(*)::int AS n FROM social_publish_jobs WHERE status = $1`,
        [status]
      )
    : await pool.query(
        `SELECT count(*)::int AS n FROM social_publish_jobs`
      );
  return rows[0].n as number;
}
