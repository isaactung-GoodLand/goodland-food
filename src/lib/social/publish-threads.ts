/**
 * Threads 發布模組
 *
 * 官方流程（2026-12-10 查證 developers.facebook.com）
 * ------------------------------------------------------------
 *  1. 建立容器  POST https://graph.threads.com/v1.0/{THREADS_USER_ID}/threads
 *                body: { media_type, text | video_url | image_url }
 *  2. 等約 30 秒（官方建議，等容器把媒體處理完）
 *  3. 發布      POST https://graph.threads.com/v1.0/{THREADS_USER_ID}/threads_publish
 *                body: { creation_id: "<container_id>" } → Threads Media ID
 *
 * 注意 Threads 是獨立 host
 * ----------------------
 *  Threads API v1.0 固定版本，**不跟 Graph API v27.0 走**，
 *  必須打 graph.threads.com。graphFetch 收到 http 開頭的 path
 *  會改走絕對網址並自動附上 access_token，所以這裡直接傳絕對 URL。
 *
 * media_type 合法值
 * -----------------
 *  只有 TEXT | IMAGE | VIDEO | CAROUSEL。本模組處理前三者
 *  （CAROUSEL 需要多個 media id，流程與規格都不同，另行實作）。
 *
 * 權限需求
 * --------
 *  threads_basic（必選）、threads_content_publish。
 *
 * 限制
 * ----
 *  - TEXT 文案上限 500 **字元**（官方說明以 UTF-8 bytes 計，
 *    因此 emoji 一個算 4 bytes → 這裡用 byte length 判定）
 *  - VIDEO 最長 300 秒、≤1GB
 *  - 媒體必須是公開可存取的 URL
 *  - 額度：每 profile 24 小時 250 則
 *
 * 安全
 * ----
 *  token 一律從參數傳入，不寫死、不寫進 log；
 *  錯誤訊息一律經 scrubToken 洗過。
 */

import {
  THREADS_BASE,
  describeError,
  isRetryableError,
  scrubToken,
  graphFetch,
} from '@/lib/social/graph';

export interface ThreadsPublishInput {
  /** Threads 帳號 id（不是 Page id） */
  threadsUserId: string;
  token: string;
  /** 公開可存取的 https URL（media_type=VIDEO 時必填） */
  videoUrl?: string | null;
  /** media_type: TEXT | IMAGE | VIDEO */
  mediaType: 'TEXT' | 'IMAGE' | 'VIDEO';
  /** TEXT 最多 500 字元 */
  text?: string | null;
  /** IMAGE 用的公開 URL */
  imageUrl?: string | null;
  isAiGenerated?: boolean;
  /** publish 前等待毫秒（官方建議 30 秒，測試設 0） */
  waitBeforePublishMs?: number;
}

export interface PublishResult {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
}

// ─────────────────────────────────────────────────────────────
// 常數
// ─────────────────────────────────────────────────────────────

/** Threads 文案上限（官方：500 字元） */
export const THREADS_TEXT_LIMIT = 500;

/** 官方建議的 publish 前等待時間（毫秒） */
export const THREADS_DEFAULT_WAIT_MS = 30_000;

/** 本模組支援的 media_type */
export const THREADS_MEDIA_TYPES = ['TEXT', 'IMAGE', 'VIDEO'] as const;

// ─────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Threads 的媒體網址必須是公開可存取的 https URL */
export function isPublicHttpsUrl(url: string): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:';
}

/**
 * 截斷文案到 Threads 上限。
 *
 * 官方說明：字數限制 500，**以 UTF-8 bytes 計算**。
 * 這代表一個 emoji（4 bytes）會吃掉 4 個額度，
 * 所以這裡用 Buffer.byteLength() 判定，而不是 JS 的 string.length。
 * 截斷時不切斷 surrogate pair（避免產生半個 emoji 的亂碼）。
 */
export function truncateThreadsText(text: string): { text: string; truncated: boolean } {
  const src = text ?? '';
  if (Buffer.byteLength(src, 'utf8') <= THREADS_TEXT_LIMIT) {
    return { text: src, truncated: false };
  }
  const chars = Array.from(src);
  let out = '';
  let bytes = 0;
  for (const ch of chars) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (bytes + size > THREADS_TEXT_LIMIT) break;
    bytes += size;
    out += ch;
  }
  return { text: out, truncated: true };
}

function fail(
  stages: { step: string; ok: boolean; detail?: string }[],
  step: string,
  error: string,
  retryable: boolean,
  detail?: string
): PublishResult {
  stages.push({ step, ok: false, detail: detail ?? error });
  return { ok: false, contentId: null, permalink: null, error, retryable, stages };
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

/**
 * 發布一則 Threads貼文。
 *
 * 回傳值不會 throw：所有失敗都包在 PublishResult 裡。
 */
export async function publishThreadsPost(input: ThreadsPublishInput): Promise<PublishResult> {
  const {
    threadsUserId,
    token,
    videoUrl,
    mediaType,
    text,
    imageUrl,
    isAiGenerated,
    waitBeforePublishMs = THREADS_DEFAULT_WAIT_MS,
  } = input;

  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：參數驗證（不呼叫任何 API）──
  if (!(THREADS_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    return fail(
      stages,
      'validate',
      `media_type 非法：${String(mediaType)}（合法值：TEXT / IMAGE / VIDEO）`,
      false,
      `media_type=${String(mediaType)}`
    );
  }

  const body: Record<string, string | number | boolean | undefined | null> = {
    media_type: mediaType,
  };

  if (mediaType === 'TEXT') {
    if (!text) {
      return fail(stages, 'validate', 'media_type=TEXT 時 text 為必填', false, '缺少 text');
    }
    const t = truncateThreadsText(text);
    body.text = t.text;
    stages.push({
      step: 'validate',
      ok: true,
      detail: t.truncated
        ? `text 超過 ${THREADS_TEXT_LIMIT} bytes，已截斷`
        : '參數驗證通過',
    });
  } else if (mediaType === 'VIDEO') {
    if (!videoUrl) {
      return fail(stages, 'validate', 'media_type=VIDEO 時 videoUrl 為必填', false, '缺少 videoUrl');
    }
    if (!isPublicHttpsUrl(videoUrl)) {
      return fail(
        stages,
        'validate',
        '影片網址必須是公開可存取的 https URL（Meta 端需要自行抓取該網址）',
        false,
        `videoUrl 不合法：${scrubToken(String(videoUrl), token)}`
      );
    }
    body.video_url = videoUrl;
    if (text) body.text = truncateThreadsText(text).text;
    stages.push({ step: 'validate', ok: true, detail: '參數驗證通過' });
  } else {
    // IMAGE
    if (!imageUrl) {
      return fail(stages, 'validate', 'media_type=IMAGE 時 imageUrl 為必填', false, '缺少 imageUrl');
    }
    if (!isPublicHttpsUrl(imageUrl)) {
      return fail(
        stages,
        'validate',
        '圖片網址必須是公開可存取的 https URL',
        false,
        `imageUrl 不合法：${scrubToken(String(imageUrl), token)}`
      );
    }
    body.image_url = imageUrl;
    if (text) body.text = truncateThreadsText(text).text;
    stages.push({ step: 'validate', ok: true, detail: '參數驗證通過' });
  }

  if (isAiGenerated != null) body.is_ai_generated = isAiGenerated;

  // ── 步驟 1：建立容器 ──
  let containerId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads`,
      token,
      { body, retries: 0 }
    );
    containerId = String(res.data?.id ?? '');
    if (!containerId) {
      return fail(stages, 'create_container', '建立容器失敗：回應缺少 container id', false);
    }
    stages.push({ step: 'create_container', ok: true, detail: `container=${containerId}` });
  } catch (e) {
    const err = describeError(e);
    return fail(
      stages,
      'create_container',
      `建立容器失敗：${scrubToken(err, token)}`,
      isRetryableError(e),
      err
    );
  }

  // ── 步驟 2：等待（官方建議約 30 秒，讓媒體處理完）──
  if (waitBeforePublishMs > 0) {
    await sleep(waitBeforePublishMs);
    stages.push({ step: 'wait', ok: true, detail: `等待 ${waitBeforePublishMs}ms` });
  } else {
    stages.push({ step: 'wait', ok: true, detail: '略過等待' });
  }

  // ── 步驟 3：發布 ──
  let mediaId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads_publish`,
      token,
      { body: { creation_id: containerId }, retries: 0 }
    );
    mediaId = String(res.data?.id ?? '');
    if (!mediaId) {
      return fail(stages, 'publish', '發布失敗：回應缺少 media id', false);
    }
    stages.push({ step: 'publish', ok: true, detail: `media=${mediaId}` });
  } catch (e) {
    const err = describeError(e);
    return fail(
      stages,
      'publish',
      `發布失敗：${scrubToken(err, token)}`,
      isRetryableError(e),
      err
    );
  }

  // Threads API 未提供穩定的 permalink 欄位 → 回傳 null（不影響成功判定）
  return { ok: true, contentId: mediaId, permalink: null, error: null, retryable: false, stages };
}
