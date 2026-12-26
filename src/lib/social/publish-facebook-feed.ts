/**
 * Facebook 圖文貼文發布（非 Reel）
 *
 * 路由概念：POST /{PAGE_ID}/feed
 *
 * 為什麼需要這一支（2026-12-26）
 * --------------------------------
 * 原本專案只有 `publish-facebook.ts` 的 **Reel** 發布路徑，
 * 而 Reel 端點（/video_reels）**強制需要影片** → 沒有 media_url 就會失敗。
 *
 * 實際情況：Isaac 要求把 #1254~#1259 的影片移除（改成圖文貼文）。
 *   移除影片後如果沒有這條路 → 核准時直接報
 *   「Facebook 貼文需要媒體（media_path 或 media_url）」，而且發布階段也會失敗。
 *
 * → 這一支補上 Facebook 圖文貼文的路徑：
 *   - 純文字：POST /{PAGE_ID}/feed  body { message }
 *   - 帶圖：  POST /{PAGE_ID}/feed  body { message, attached_media: [{ media: { image: { url } } }] }
 *
 * ⚠️ Facebook 圖文貼文的「多圖」需要先上傳到 unpublished photo 再 attach，
 *    這支先支援「最多 10 張圖」的 carousel（用 /{PAGE_ID}/photos 建立
 *    unpublished 相片，再帶 published=false + attached_media）。
 *    圖片必須是 Meta 能抓到的**公開 https URL**。
 *
 * 權限需求：pages_manage_posts、pages_read_engagement
 */

import {
  GRAPH_VERSION,
  GraphError,
  classifyError,
  describeError,
  graphFetch,
  isRetryableError,
  isRetryableKind,
  scrubToken,
  type FailureKind,
} from '@/lib/social/graph';

/** Facebook 貼文文字上限。 */
export const MAX_FB_CAPTION_LENGTH = 2200;

/** 單則貼文最多幾張圖（Facebook 圖文貼文上限 10 張）。 */
export const MAX_FB_PHOTOS = 10;

export interface FacebookFeedInput {
  pageId: string;
  pageToken: string;
  /** 貼文文字 */
  caption: string;
  /** 圖片網址（公開 https URL）。最多 10 張。 */
  imageUrls?: string[] | null;
  /** 選填：連結（附在貼文裡） */
  link?: string | null;
}

export interface FeedPublishResult {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
  kind?: FailureKind | null;
}

/** 說明文字截斷（超過上限時截到上限-1 + 省略號） */
export function truncateFbCaption(caption: string): string {
  const text = caption ?? '';
  if ([...text].length <= MAX_FB_CAPTION_LENGTH) return text;
  return [...text].slice(0, MAX_FB_CAPTION_LENGTH - 1).join('') + '…';
}

/** 把 GraphError 轉成回傳結果（這支永不丟例外） */
function fail(
  e: unknown,
  pageToken: string,
  stages: FeedPublishResult['stages'],
  step: string
): FeedPublishResult {
  const detail = scrubToken(describeError(e), pageToken);
  stages.push({ step, ok: false, detail });
  return {
    ok: false,
    contentId: null,
    permalink: null,
    error: detail,
    retryable: isRetryableError(e),
    stages,
    kind: e instanceof GraphError ? e.kind : 'unknown',
  };
}

/**
 * 發布一則 Facebook 圖文貼文（純文字或帶圖）。
 *
 * 步驟：
 *   1. 若有圖 → 先建立 unpublished 相片（/photos, published=false）
 *   2. POST /{PAGE_ID}/feed，帶 message + attached_media
 */
export async function publishFacebookFeed(
  input: FacebookFeedInput
): Promise<FeedPublishResult> {
  const { pageId, pageToken } = input;
  const stages: FeedPublishResult['stages'] = [];

  const images = (input.imageUrls ?? []).filter(
    (u) => typeof u === 'string' && u.trim() !== ''
  );

  if (images.length > MAX_FB_PHOTOS) {
    const detail = `圖片 ${images.length} 張，超過 Facebook 圖文貼文上限 ${MAX_FB_PHOTOS} 張`;
    stages.push({ step: 'preflight', ok: false, detail });
    return {
      ok: false,
      contentId: null,
      permalink: null,
      error: detail,
      retryable: false,
      stages,
      kind: 'invalid_request',
    };
  }

  const caption = truncateFbCaption(input.caption ?? '');
  const captionTruncated = caption !== (input.caption ?? '');

  // ── 步驟 1：建立 unpublished 相片（有圖才需要）──
  const photoIds: string[] = [];
  for (const url of images) {
    try {
      const res = await graphFetch<{ id?: string }>(
        `/${pageId}/photos`,
        pageToken,
        {
          body: {
            url,
            published: false,
            access_token: pageToken,
          },
          retries: 1,
        }
      );
      const id = String(res.data?.id ?? '');
      if (!id) {
        throw new GraphError(
          'photos 回應缺少 id',
          0,
          null,
          'invalid_request',
          false,
          null
        );
      }
      photoIds.push(id);
    } catch (e) {
      return fail(e, pageToken, stages, 'photo');
    }
  }
  if (photoIds.length > 0) {
    stages.push({ step: 'photo', ok: true, detail: `${photoIds.length} 張相片已建立` });
  }

  // ── 步驟 2：建立貼文 ──
  const body: Record<string, string | number | boolean | null | undefined> = {
    message: caption,
    access_token: pageToken,
  };
  if (input.link) body.link = input.link;
  if (photoIds.length > 0) {
    // ⚠️⚠️ 2026-12-26 實測修正：attached_media 的正確格式是 **`media_fbid`**。
    //
    //    ❌ 舊寫法（會失敗）：`{ media: { image: { url: ... } } }`
    //       → Meta 回 `(#100) Invalid keys "media" were found in param "attached_media[0]"`
    //       → **FB 圖文貼文 100% 失敗**（之前沒有真實發布過，所以沒發現）
    //
    //    ✅ 實測可用：`{ media_fbid: "<photo_id>" }`
    //       （photo_id 來自步驟 1 的 POST /{page}/photos?published=false）
    //
    //    ⚠️ `image: { url }` 那種寫法也不行（實測同樣回 #100）。
    body.attached_media = photoIds.map((id) => ({
      media_fbid: id,
    })) as unknown as string;
  }

  try {
    const res = await graphFetch<{ id?: string; permalink_url?: string }>(
      `/${pageId}/feed`,
      pageToken,
      { body, retries: 1 }
    );
    const contentId = String(res.data?.id ?? '');
    const permalink =
      res.data?.permalink_url != null ? String(res.data.permalink_url) : null;
    stages.push({
      step: 'feed',
      ok: true,
      detail: `id=${contentId}${captionTruncated ? ' caption=已截斷' : ''}${
        photoIds.length ? ` photos=${photoIds.length}` : ''
      }`,
    });
    return {
      ok: true,
      contentId,
      permalink,
      error: null,
      retryable: false,
      stages,
      kind: null,
    };
  } catch (e) {
    return fail(e, pageToken, stages, 'feed');
  }
}

export { classifyError, isRetryableKind };
