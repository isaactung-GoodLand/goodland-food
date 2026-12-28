/**
 * Threads 輪播（CAROUSEL）發布
 *
 * ⭐ 2026-12-26 新增。官方規格（developers.facebook.com/docs/threads/posts）：
 *
 *   1. 每張圖各建一個容器
 *      POST /{threads-user-id}/threads
 *      { media_type: 'IMAGE', image_url: '...', is_carousel_item: 'true' }
 *   2. 建輪播容器
 *      POST /{threads-user-id}/threads
 *      { media_type: 'CAROUSEL', children: 'id1,id2,...', text: '...' }
 *   3. 發布
 *      POST /{threads-user-id}/threads_publish
 *      { creation_id: '<carousel container id>' }
 *
 * 限制：
 *   - 至少 2 張，最多 20 張（圖片/影片混合）
 *   - 輪播算 1 則貼文（不佔多則配額）
 *   - CAROUSEL 不能用於單則貼文
 */

import { graphFetch, scrubToken } from '@/lib/social/graph';
// isPublicHttpsUrl 定義在 publish-threads.ts（單則貼文模組），共用它的實作
import { isPublicHttpsUrl } from '@/lib/social/publish-threads';

const THREADS_BASE = 'https://graph.threads.com/v1.0';

/** 官方限制：2–20 張 */
export const THREADS_CAROUSEL_MIN = 2;
export const THREADS_CAROUSEL_MAX = 20;

export interface CarouselPublishInput {
  /** Threads 帳號 id（不是 Page id） */
  threadsUserId: string;
  token: string;
  /** 圖片公開網址（1–20 張）。順序 = 輪播順序 */
  imageUrls: string[];
  /** 貼文文字（最多 500 bytes） */
  text?: string | null;
  isAiGenerated?: boolean;
  /**
   * 🔴 2026-12-28 新增：要回覆的貼文 id（官方參數 reply_to_id）。
   *
   * 為什麼補這個
   * ------------
   * `publish-threads.ts`（單則）有 `reply_to_id`，但**輪播路徑沒有**
   * → 多圖主貼的自回覆會發成**獨立貼文**（不是回覆）→ 垃圾串。
   * → 而且產品篇（culture 9 筆 / product 7 筆 threads 草稿）幾乎都是多圖。
   *
   * ⚠️ 官方規格：reply_to_id 只能帶在**最後那個容器**（media_type=CAROUSEL）上，
   *    子容器（is_carousel_item=true）不能帶。
   */
  replyToId?: string | null;
  /** 每個子容器輪詢 ready 的最長毫秒（預設 90 秒） */
  containerReadyTimeoutMs?: number;
  /** 輪詢間隔毫秒（預設 2000） */
  containerPollIntervalMs?: number;
}

export interface CarouselPublishResult {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
}

function fail(
  stages: { step: string; ok: boolean; detail?: string }[],
  step: string,
  detail: string,
  retryable: boolean,
  error?: string
): CarouselPublishResult {
  stages.push({ step, ok: false, detail });
  return {
    ok: false,
    contentId: null,
    permalink: null,
    error: error ?? detail,
    retryable,
    stages,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

function isRetryableError(e: unknown): boolean {
  const msg = describeError(e).toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('temporarily') ||
    msg.includes('rate') ||
    msg.includes('5') && msg.includes('error') ||
    msg.includes('connection')
  );
}

/**
 * 等待單一容器 ready（輪詢 status）
 */
async function waitContainerReady(
  containerId: string,
  token: string,
  timeoutMs: number,
  intervalMs: number
): Promise<{ ready: boolean; status: string; errorMessage?: string; unsupported?: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let status = 'UNKNOWN';
  let errorMessage: string | undefined;

  while (Date.now() < deadline) {
    try {
      const res = await graphFetch<{ status?: string; error_message?: string }>(
        `${THREADS_BASE}/${containerId}?fields=status,error_message`,
        token,
        { retries: 1 }
      );
      const raw = res.data?.status;
      if (!raw) {
        // 端點不支援 status → 相容路徑，不阻塞
        return { ready: true, status: 'UNSUPPORTED', unsupported: true };
      }
      status = String(raw);
      errorMessage = res.data?.error_message;
      if (status === 'FINISHED' || status === 'PUBLISHED') {
        return { ready: true, status, errorMessage, unsupported: false };
      }
      if (status === 'ERROR' || status === 'EXPIRED') {
        return { ready: false, status, errorMessage, unsupported: false };
      }
    } catch {
      // 容器尚未建立完成是正常現象，繼續輪詢
    }
    await sleep(intervalMs);
  }
  return { ready: false, status, errorMessage, unsupported: false };
}

/**
 * 發布輪播貼文（2–20 張圖）
 */
export async function publishThreadsCarousel(
  input: CarouselPublishInput
): Promise<CarouselPublishResult> {
  const {
    threadsUserId,
    token,
    imageUrls,
    text,
    isAiGenerated,
    replyToId,
    containerReadyTimeoutMs = 90_000,
    containerPollIntervalMs = 2000,
  } = input;

  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：驗證 ──
  const urls = (imageUrls ?? []).filter((u): u is string => Boolean(u && u.trim()));
  if (urls.length < THREADS_CAROUSEL_MIN) {
    return fail(
      stages,
      'validate',
      `輪播至少需要 ${THREADS_CAROUSEL_MIN} 張圖，目前只有 ${urls.length} 張`,
      false,
      '圖片數量不足'
    );
  }
  if (urls.length > THREADS_CAROUSEL_MAX) {
    return fail(
      stages,
      'validate',
      `輪播最多 ${THREADS_CAROUSEL_MAX} 張圖，目前有 ${urls.length} 張`,
      false,
      '圖片數量超過上限'
    );
  }
  for (const u of urls) {
    if (!isPublicHttpsUrl(u)) {
      return fail(
        stages,
        'validate',
        `圖片網址必須是公開可存取的 https URL：${scrubToken(u, token)}`,
        false,
        '圖片網址不合法'
      );
    }
  }
  stages.push({ step: 'validate', ok: true, detail: `${urls.length} 張圖` });

  // ── 步驟 1：建立每張圖的子容器 ──
  const childIds: string[] = [];
  for (let i = 0; i < urls.length; i++) {
    const body: Record<string, string> = {
      media_type: 'IMAGE',
      image_url: urls[i],
      is_carousel_item: 'true',
    };
    try {
      const res = await graphFetch<{ id?: string }>(
        `${THREADS_BASE}/${threadsUserId}/threads`,
        token,
        { body, retries: 0 }
      );
      const id = String(res.data?.id ?? '');
      if (!id) {
        return fail(stages, 'create_children', `第 ${i + 1} 張圖建立子容器失敗：回應缺少 id`, false);
      }
      childIds.push(id);
    } catch (e) {
      const err = describeError(e);
      return fail(
        stages,
        'create_children',
        `第 ${i + 1} 張圖建立子容器失敗：${scrubToken(err, token)}`,
        isRetryableError(e),
        err
      );
    }
  }
  stages.push({ step: 'create_children', ok: true, detail: `${childIds.length} 個子容器` });

  // ── 步驟 2：等待子容器 ready ──
  for (let i = 0; i < childIds.length; i++) {
    const r = await waitContainerReady(
      childIds[i],
      token,
      containerReadyTimeoutMs,
      containerPollIntervalMs
    );
    if (!r.ready) {
      const detail =
        r.status === 'ERROR'
          ? `第 ${i + 1} 張圖處理失敗：${r.errorMessage ?? '未提供原因'}`
          : r.status === 'EXPIRED'
            ? `第 ${i + 1} 張圖容器已過期`
            : `第 ${i + 1} 張圖等待 ready 超時（最後狀態=${r.status}）`;
      return fail(stages, 'wait_children', detail, false, detail);
    }
  }
  stages.push({ step: 'wait_children', ok: true, detail: '全部子容器 ready' });

  // ── 步驟 3：建立輪播容器 ──
  const carouselBody: Record<string, string> = {
    media_type: 'CAROUSEL',
    children: childIds.join(','),
  };
  if (text) carouselBody.text = text;
  if (isAiGenerated != null) carouselBody.is_ai_generated = String(isAiGenerated);
  // 🔴 2026-12-28：reply_to_id 帶在**輪播容器**上（不是子容器）
  //    → 多圖主貼的自回覆才會真的變成「回覆」，而不是獨立貼文。
  if (replyToId) carouselBody.reply_to_id = replyToId;

  let carouselId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads`,
      token,
      { body: carouselBody, retries: 0 }
    );
    carouselId = String(res.data?.id ?? '');
    if (!carouselId) {
      return fail(stages, 'create_carousel', '建立輪播容器失敗：回應缺少 id', false);
    }
    stages.push({ step: 'create_carousel', ok: true, detail: `container=${carouselId}` });
  } catch (e) {
    const err = describeError(e);
    return fail(
      stages,
      'create_carousel',
      `建立輪播容器失敗：${scrubToken(err, token)}`,
      isRetryableError(e),
      err
    );
  }

  // ── 步驟 4：等待輪播容器 ready ──
  const rc = await waitContainerReady(
    carouselId,
    token,
    containerReadyTimeoutMs,
    containerPollIntervalMs
  );
  if (!rc.ready) {
    const detail =
      rc.status === 'ERROR'
        ? `輪播容器處理失敗：${rc.errorMessage ?? '未提供原因'}`
        : `等待輪播容器 ready 超時（最後狀態=${rc.status}）`;
    return fail(stages, 'wait_carousel', detail, false, detail);
  }
  stages.push({ step: 'wait_carousel', ok: true, detail: `狀態=${rc.status}` });

  // ── 步驟 5：發布 ──
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads_publish`,
      token,
      { body: { creation_id: carouselId }, retries: 0 }
    );
    const mediaId = String(res.data?.id ?? '');
    if (!mediaId) {
      return fail(stages, 'publish', '發布失敗：回應缺少 media id', false);
    }
    stages.push({ step: 'publish', ok: true, detail: `media=${mediaId}` });
    return { ok: true, contentId: mediaId, permalink: null, error: null, retryable: false, stages };
  } catch (e) {
    const err = describeError(e);
    return fail(stages, 'publish', `發布失敗：${scrubToken(err, token)}`, isRetryableError(e), err);
  }
}
