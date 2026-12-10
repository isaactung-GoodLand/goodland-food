/**
 * Instagram（專業帳號）Reel 發布模組
 *
 * 官方流程（2026-12-10 查證 developers.facebook.com）
 * ------------------------------------------------------------
 *  1. 建立容器  POST /{IG_ID}/media         body: media_type=REELS + video_url + caption …
 *  2. 輪詢狀態  GET  /{CONTAINER_ID}?fields=status_code  → FINISHED / IN_PROGRESS / EXPIRED / ERROR
 *  3. 發布      POST /{IG_ID}/media_publish  body: { creation_id: "<CONTAINER_ID>" } → IG Media ID
 *  4. 取永久連結 GET /{MEDIA_ID}?fields=permalink（選填，失敗不影響發布成功）
 *
 * 權限需求
 * --------
 *  instagram_basic、instagram_content_publish；
 *  走 Facebook Login 另外需要 pages_read_engagement、pages_show_list。
 *
 * 為什麼 videoUrl 一定要 http(s)
 * ------------------------------
 *  官方原文："We cURL the video using the passed-in URL, so it must be on a public server."
 *  → 不是公開 http(s) 位址（file://、ftp://、本機路徑）一定失敗，
 *    而且重試也不會變好（不可 retry），必須在呼叫 API 前就先擋掉。
 *
 * 限制
 * ----
 *  - caption 上限 2200 字元（超過自動截斷）
 *  - Reel 影片：3 秒–15 分鐘、≤300MB、寬 ≤1920、建議 9:16
 *  - 額度：每 IG 帳號 24 小時 100 則
 *
 * 安全
 * ----
 *  token 一律從參數傳入，不寫死、不寫進 log；
 *  錯誤訊息一律經 scrubToken 洗過，避免 token 被 Meta 回傳時外洩。
 */

import {
  describeError,
  isRetryableError,
  scrubToken,
  graphFetch,
} from '@/lib/social/graph';
import { PLATFORM_LIMITS } from '@/lib/social/video-spec';

export interface InstagramPublishInput {
  /** IG 專業帳號數字 id */
  igUserId: string;
  token: string;
  /** 必須是公開可存取的 https URL */
  videoUrl: string;
  caption: string;
  /** 選填：封面圖 URL */
  coverUrl?: string | null;
  /** 選填：thumb_offset（毫秒） */
  thumbOffset?: number | null;
  /** 選填：是否同時分享到 feed */
  shareToFeed?: boolean;
  isAiGenerated?: boolean;
  /** 等待 container 就緒的間隔毫秒（測試用設 0） */
  pollIntervalMs?: number;
  /** 等待次數上限 */
  maxPolls?: number;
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

/** IG caption 硬上限（字元） */
export const IG_CAPTION_LIMIT = 2200;

/** 預設輪詢次數上限 */
const DEFAULT_MAX_POLLS = 5;

/** 預設輪詢間隔（毫秒） */
const DEFAULT_POLL_INTERVAL_MS = 60_000;

/** container 狀態：只有 FINISHED / PUBLISHED 可以往下走 */
const READY_STATUSES = new Set(['FINISHED', 'PUBLISHED']);

/**
 * IG Reel 的影片硬上限（取自 video-spec 的平台限制表）
 * 供上層顯示錯誤訊息或前置檢查用。
 */
export const INSTAGRAM_LIMITS = PLATFORM_LIMITS.instagram;

// ─────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 檢查影片網址是否為可公開存取的 http(s) URL。
 * 官方要求 Meta 端能 cURL 這個網址，所以本機路徑（file://）與
 * ftp:// 這類非 http(s) 的協定一律拒絕。
 */
export function isPublicHttpUrl(url: string): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'http:' || u.protocol === 'https:';
}

/**
 * 截斷 caption 到 IG 上限 2200 字元。
 * 以「字元（code point）」計算，避免 emoji 被算成 2 個字元而誤判長度。
 */
export function truncateCaption(caption: string): { text: string; truncated: boolean } {
  const chars = Array.from(caption ?? '');
  if (chars.length <= IG_CAPTION_LIMIT) return { text: caption ?? '', truncated: false };
  return { text: chars.slice(0, IG_CAPTION_LIMIT).join(''), truncated: true };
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
 * 發布一支 IG Reel。
 *
 * 回傳值不會 throw：所有失敗都包在 PublishResult 裡，
 * 由上層（outbox）決定要不要重試（看 retryable）。
 */
export async function publishInstagramReel(
  input: InstagramPublishInput
): Promise<PublishResult> {
  const {
    igUserId,
    token,
    videoUrl,
    caption,
    coverUrl,
    thumbOffset,
    shareToFeed,
    isAiGenerated,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxPolls = DEFAULT_MAX_POLLS,
  } = input;

  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：參數驗證（不呼叫任何 API）──
  if (!isPublicHttpUrl(videoUrl)) {
    return fail(
      stages,
      'validate',
      '影片網址必須是公開可存取的 http(s) URL（Meta 端需要自行抓取該網址）',
      false,
      `videoUrl 不合法：${scrubToken(String(videoUrl), token)}`
    );
  }

  const { text: finalCaption, truncated } = truncateCaption(caption ?? '');
  stages.push({
    step: 'validate',
    ok: true,
    detail: truncated
      ? `caption 超過 ${IG_CAPTION_LIMIT} 字元，已截斷`
      : '參數驗證通過',
  });

  // ── 步驟 1：建立容器 ──
  const body: Record<string, string | number | boolean | undefined | null> = {
    media_type: 'REELS',
    video_url: videoUrl,
    caption: finalCaption,
  };
  if (coverUrl != null && coverUrl !== '') body.cover_url = coverUrl;
  if (thumbOffset != null) body.thumb_offset = thumbOffset;
  if (shareToFeed != null) body.share_to_feed = shareToFeed;
  if (isAiGenerated != null) body.is_ai_generated = isAiGenerated;

  let containerId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `/${igUserId}/media`,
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

  // ── 步驟 2：輪詢容器狀態 ──
  let ready = false;
  let lastStatus = '';
  for (let i = 0; i < Math.max(1, maxPolls); i++) {
    if (i > 0) await sleep(pollIntervalMs);
    let status: string;
    try {
      const res = await graphFetch<{ status_code?: string }>(
        `/${containerId}`,
        token,
        { params: { fields: 'status_code' }, retries: 0 }
      );
      status = String(res.data?.status_code ?? '');
    } catch (e) {
      const err = describeError(e);
      return fail(
        stages,
        'poll_status',
        `查詢容器狀態失敗：${scrubToken(err, token)}`,
        isRetryableError(e),
        err
      );
    }
    lastStatus = status;
    if (READY_STATUSES.has(status)) {
      ready = true;
      stages.push({
        step: 'poll_status',
        ok: true,
        detail: `第 ${i + 1} 次輪詢取得 ${status}`,
      });
      break;
    }
    if (status === 'EXPIRED' || status === 'ERROR') {
      return fail(
        stages,
        'poll_status',
        `容器處理失敗（status_code=${status}）`,
        false,
        `第 ${i + 1} 次輪詢取得 ${status}`
      );
    }
  }

  if (!ready) {
    // 到上限仍未 FINISHED → 有可能只是 Meta 端轉碼較慢，值得排隊再試
    return fail(
      stages,
      'poll_status',
      `容器在 ${maxPolls} 次輪詢後仍未就緒（最後狀態 ${lastStatus || '未知'}）`,
      true,
      `已輪詢 ${maxPolls} 次，最後 status_code=${lastStatus || '未知'}`
    );
  }

  // ── 步驟 3：發布 ──
  let mediaId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `/${igUserId}/media_publish`,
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

  // ── 步驟 4：取永久連結（選填，失敗不影響發布成功）──
  let permalink: string | null = null;
  try {
    const res = await graphFetch<{ permalink?: string }>(
      `/${mediaId}`,
      token,
      { params: { fields: 'permalink' }, retries: 0 }
    );
    permalink = res.data?.permalink ? String(res.data.permalink) : null;
    stages.push({
      step: 'permalink',
      ok: true,
      detail: permalink ?? '未取得 permalink',
    });
  } catch (e) {
    const err = describeError(e);
    stages.push({ step: 'permalink', ok: false, detail: err });
  }

  return { ok: true, contentId: mediaId, permalink, error: null, retryable: false, stages };
}
