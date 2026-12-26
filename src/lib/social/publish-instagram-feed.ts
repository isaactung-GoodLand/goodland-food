/**
 * Instagram 圖文貼文（單張圖片）與輪播（CAROUSEL）發布
 *
 * ⭐ 2026-12-26 新增。原本 `publish-instagram.ts` 只支援 Reel（影片），
 *    但甘田的 IG 內容是「產品圖文」，不是短影音 → 必須補圖文路徑。
 *
 * 官方流程（developers.facebook.com/documentation/instagram-platform/content-publishing）
 * ----------------------------------------------------------------------------
 *  單張圖片
 *    1. 建立容器  POST /{IG_ID}/media   { image_url, caption }
 *    2. 發布      POST /{IG_ID}/media_publish  { creation_id }
 *
 *  輪播（2–20 張，圖片/影片可混合）
 *    1. 每張各建一個子容器
 *       POST /{IG_ID}/media  { image_url, is_carousel_item: 'true' }
 *    2. 建輪播容器
 *       POST /{IG_ID}/media  { media_type: 'CAROUSEL', children: 'id1,id2,...', caption }
 *    3. 發布
 *       POST /{IG_ID}/media_publish  { creation_id }
 *
 * 限制（官方原文）
 * ----------------------------------------------------------------------------
 *  - 輪播最多 20 張，輪播算 1 則貼文
 *  - 輪播圖片會**依第一張的裁切比例**統一裁切（預設 1:1）→ 素材比例不一致會被裁
 *  - 圖片只支援 JPEG（MPO/JPS 不支援）
 *  - 容器 24 小時後過期；帳號 24 小時內最多建 400 個容器
 *  - 發布額度：24 小時 100 則（輪播算 1 則）
 *  - 媒體必須是**公開可存取的 URL**（官方原文："We cURL media used in publishing
 *    attempts, so the media must be hosted on a publicly accessible server"）
 *
 * 權限
 * ----------------------------------------------------------------------------
 *  - Facebook Login 架構：instagram_basic + instagram_content_publish + pages_read_engagement
 *  - Host：graph.facebook.com（走 Facebook Login 時）
 *
 * 安全
 * ----------------------------------------------------------------------------
 *  - token 一律從參數傳入，不寫死、不寫進 log
 *  - 錯誤訊息一律經 scrubToken 洗過
 */

import {
  describeError,
  isRetryableError,
  scrubToken,
  graphFetch,
  type FailureKind,
} from '@/lib/social/graph';

/** IG 輪播最少幾張（官方：最多 20，至少 2 才算輪播） */
export const IG_CAROUSEL_MIN = 2;
/** IG 輪播最多幾張（官方原文） */
export const IG_CAROUSEL_MAX = 20;
/** IG caption 硬上限（字元） */
export const IG_CAPTION_LIMIT = 2200;

export interface InstagramFeedInput {
  /** IG 專業帳號數字 id */
  igUserId: string;
  token: string;
  /** 圖片公開網址（公開 http(s) URL）。單張時 1 張，輪播時 2–20 張 */
  imageUrls: string[];
  /** 貼文文字（最多 2200 字元，超過自動截斷） */
  caption?: string | null;
  /** 是否標記為 AI 生成內容 */
  isAiGenerated?: boolean;
  /**
   * 是否強制當輪播發。
   * 預設：圖片 ≥2 張自動走輪播，1 張走單張。
   */
  forceCarousel?: boolean;
  /** 輪詢間隔毫秒（測試設 0） */
  pollIntervalMs?: number;
  /** 輪詢次數上限 */
  maxPolls?: number;
}

export interface InstagramFeedResult {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
  kind?: FailureKind | null;
}

// ─────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 檢查媒體網址是否為可公開存取的 http(s) URL。
 *
 * 官方要求 Meta 端能 cURL 這個網址 → file://、ftp://、本機路徑一律拒絕，
 * 而且重試也不會變好（不可 retry），必須在呼叫 API 之前就擋掉。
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

/**
 * 判斷這批媒體應該走輪播還是單張。
 * 官方：輪播至少 2 張。
 */
export function shouldUseCarousel(
  imageUrls: string[],
  forceCarousel?: boolean
): boolean {
  if (forceCarousel === true) return true;
  return (imageUrls ?? []).length >= IG_CAROUSEL_MIN;
}

function fail(
  stages: { step: string; ok: boolean; detail?: string }[],
  step: string,
  detail: string,
  retryable: boolean,
  kind: FailureKind = 'unknown'
): InstagramFeedResult {
  stages.push({ step, ok: false, detail });
  return {
    ok: false,
    contentId: null,
    permalink: null,
    error: detail,
    retryable,
    stages,
    kind,
  };
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

/**
 * 發布 Instagram 圖文貼文（單張圖片或輪播）。
 *
 * 回傳值不會 throw：所有失敗都包在結果裡，由上層決定要不要重試。
 */
export async function publishInstagramFeed(
  input: InstagramFeedInput
): Promise<InstagramFeedResult> {
  const {
    igUserId,
    token,
    caption,
    isAiGenerated,
    forceCarousel,
    pollIntervalMs = 5_000,
    maxPolls = 5,
  } = input;

  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：參數驗證（不呼叫任何 API）──
  const urls = (input.imageUrls ?? []).filter(
    (u) => typeof u === 'string' && u.trim() !== ''
  );
  if (urls.length === 0) {
    return fail(stages, 'validate', '缺少圖片網址（imageUrls 為空）', false, 'invalid_request');
  }
  if (urls.length > IG_CAROUSEL_MAX) {
    return fail(
      stages,
      'validate',
      `圖片 ${urls.length} 張，超過 IG 輪播上限 ${IG_CAROUSEL_MAX} 張`,
      false,
      'invalid_request'
    );
  }
  for (const u of urls) {
    if (!isPublicHttpUrl(u)) {
      return fail(
        stages,
        'validate',
        `圖片網址必須是公開可存取的 http(s) URL：${scrubToken(u, token)}`,
        false,
        'media'
      );
    }
  }

  const { text: finalCaption, truncated } = truncateCaption(caption ?? '');
  const useCarousel = shouldUseCarousel(urls, forceCarousel);
  if (useCarousel && urls.length < IG_CAROUSEL_MIN) {
    return fail(
      stages,
      'validate',
      `輪播至少需要 ${IG_CAROUSEL_MIN} 張圖，目前只有 ${urls.length} 張`,
      false,
      'invalid_request'
    );
  }
  stages.push({
    step: 'validate',
    ok: true,
    detail: `${urls.length} 張圖 · ${useCarousel ? 'CAROUSEL' : '單張圖片'}${
      truncated ? ` · caption 已截斷（${IG_CAPTION_LIMIT} 字元）` : ''
    }`,
  });

  // ── 步驟 1：建立容器 ──
  let containerId: string;

  if (!useCarousel) {
    // 單張：不帶 media_type（官方：圖片容器省略 media_type 即為圖片）
    const body: Record<string, string | number | boolean | undefined | null> = {
      image_url: urls[0],
      caption: finalCaption,
    };
    if (isAiGenerated != null) body.is_ai_generated = isAiGenerated;
    try {
      const res = await graphFetch<{ id?: string }>(`/${igUserId}/media`, token, {
        body,
        retries: 0,
      });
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
        'unknown'
      );
    }
  } else {
    // ── 步驟 1a：每張圖建子容器 ──
    const childIds: string[] = [];
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await graphFetch<{ id?: string }>(`/${igUserId}/media`, token, {
          body: { image_url: urls[i], is_carousel_item: 'true' },
          retries: 0,
        });
        const id = String(res.data?.id ?? '');
        if (!id) {
          return fail(
            stages,
            'create_children',
            `第 ${i + 1} 張圖建立子容器失敗：回應缺少 id`,
            false
          );
        }
        childIds.push(id);
      } catch (e) {
        const err = describeError(e);
        return fail(
          stages,
          'create_children',
          `第 ${i + 1} 張圖建立子容器失敗：${scrubToken(err, token)}`,
          isRetryableError(e),
          'unknown'
        );
      }
    }
    stages.push({ step: 'create_children', ok: true, detail: `${childIds.length} 個子容器` });

    // ── 步驟 1b：輪詢子容器狀態 ──
    // 官方對圖片容器不要求輪詢（status_code 主要給影片轉碼用），
    // 但保險起見：有 status 就等 ready，沒有 status 就當成 ready（相容路徑）。
    for (let i = 0; i < childIds.length; i++) {
      const ready = await waitContainerReady(
        childIds[i],
        token,
        pollIntervalMs,
        maxPolls
      );
      if (!ready.ok) {
        return fail(stages, 'wait_children', ready.detail, false, ready.kind);
      }
    }
    stages.push({ step: 'wait_children', ok: true, detail: '子容器皆 ready' });

    // ── 步驟 1c：建立輪播容器 ──
    const carouselBody: Record<string, string | number | boolean | undefined | null> = {
      media_type: 'CAROUSEL',
      children: childIds.join(','),
      caption: finalCaption,
    };
    if (isAiGenerated != null) carouselBody.is_ai_generated = isAiGenerated;
    try {
      const res = await graphFetch<{ id?: string }>(`/${igUserId}/media`, token, {
        body: carouselBody,
        retries: 0,
      });
      containerId = String(res.data?.id ?? '');
      if (!containerId) {
        return fail(stages, 'create_carousel', '建立輪播容器失敗：回應缺少 id', false);
      }
      stages.push({ step: 'create_carousel', ok: true, detail: `container=${containerId}` });
    } catch (e) {
      const err = describeError(e);
      return fail(
        stages,
        'create_carousel',
        `建立輪播容器失敗：${scrubToken(err, token)}`,
        isRetryableError(e),
        'unknown'
      );
    }
  }

  // ── 步驟 2：發布 ──
  let mediaId: string;
  try {
    const res = await graphFetch<{ id?: string }>(`/${igUserId}/media_publish`, token, {
      body: { creation_id: containerId },
      retries: 0,
    });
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
      'unknown'
    );
  }

  // ── 步驟 3：取永久連結（選填，失敗不影響發布成功）──
  let permalink: string | null = null;
  try {
    const res = await graphFetch<{ permalink?: string }>(`/${mediaId}`, token, {
      params: { fields: 'permalink' },
      retries: 0,
    });
    permalink = res.data?.permalink ? String(res.data.permalink) : null;
    stages.push({
      step: 'permalink',
      ok: true,
      detail: permalink ?? '未取得 permalink',
    });
  } catch (e) {
    stages.push({ step: 'permalink', ok: false, detail: describeError(e) });
  }

  return {
    ok: true,
    contentId: mediaId,
    permalink,
    error: null,
    retryable: false,
    stages,
    kind: null,
  };
}

/**
 * 等待單一 IG 容器 ready。
 *
 * 回傳 { ok, detail, kind }：
 *  - ok=true  → 可以往下走（包含「端點不回 status」的相容路徑）
 *  - ok=false → detail 說明原因，kind 標示錯誤分類
 */
async function waitContainerReady(
  containerId: string,
  token: string,
  pollIntervalMs: number,
  maxPolls: number
): Promise<{ ok: boolean; detail: string; kind: FailureKind }> {
  const READY = new Set(['FINISHED', 'PUBLISHED']);
  let lastStatus = '';

  for (let i = 0; i < Math.max(1, maxPolls); i++) {
    if (i > 0) await sleep(pollIntervalMs);
    let status: string;
    try {
      const res = await graphFetch<{ status_code?: string }>(`/${containerId}`, token, {
        params: { fields: 'status_code' },
        retries: 0,
      });
      status = String(res.data?.status_code ?? '');
    } catch (e) {
      // 容器尚未建立完成是正常現象 → 繼續輪詢
      lastStatus = describeError(e).slice(0, 120);
      continue;
    }
    if (!status) {
      // 端點不回 status_code（圖片容器的常見情況）→ 視為 ready
      return { ok: true, detail: '容器已建立（無 status_code 欄位）', kind: 'unknown' };
    }
    lastStatus = status;
    if (READY.has(status)) {
      return { ok: true, detail: `狀態=${status}`, kind: 'unknown' };
    }
    if (status === 'ERROR' || status === 'EXPIRED') {
      return {
        ok: false,
        detail: `容器處理失敗（status_code=${status}）`,
        kind: 'media',
      };
    }
  }
  return {
    ok: false,
    detail: `容器在 ${maxPolls} 次輪詢後仍未就緒（最後狀態 ${lastStatus || '未知'}）`,
    kind: 'transient',
  };
}
