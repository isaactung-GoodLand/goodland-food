/**
 * 草稿的「有效媒體」解析 —— **單一事實來源**
 *
 * ⭐ 2026-12-28 新增
 *
 * 為什麼需要這個模組
 * ------------------
 * 一則草稿的媒體有三個來源欄位：`media_urls` / `media_url` / `qr_code_url`，
 * 而它們之間的關係有三條規則：
 *
 *   1. **QR Code 一定要附加到媒體清單的最後一張**（產品篇的最後一張圖）
 *      → 光看 `media_urls` 不夠，`qr_code_url` 也得算進去。
 *      🔴 舊 bug：dispatcher 發布時**從來沒把 qr_code_url 加進去**
 *        → 20 筆草稿的 QR Code 根本不會出現在貼文裡。
 *
 *   2. **影片不能當配圖**（Isaac：「如果是影片就不要用」）
 *      → 影片住在 `media_url`，配圖住在 `media_urls`。
 *
 *   3. **型別不能只看副檔名**（素材 route `/api/social/media/<id>` 沒有副檔名）
 *      → 影片素材的網址看起來跟圖片一樣 → 必須查 DB 的 mime_type。
 *
 * → dispatcher、審核台 API、發布後驗證**都走這裡** → 不會各判各的。
 */

import { mediaKindFromUrl, mediaAssetIdFromUrl } from './media-kind';

export interface JobMediaInput {
  media_url?: string | null;
  media_path?: string | null;
  media_urls?: string[] | null;
  qr_code_url?: string | null;
}

export interface ResolvedJobMedia {
  /** 實際會發出去的圖片網址（順序 = 輪播順序，QR 在最後） */
  images: string[];
  /** 影片網址（沒有就是 null） */
  video: string | null;
  /** 圖片 + 影片（影片單獨處理，不混在圖片裡） */
  imageCount: number;
  hasMedia: boolean;
}

/**
 * 解析一則草稿的媒體。
 *
 * @param job        草稿的媒體欄位
 * @param assetKind  查素材型別的函式（預設查 DB）；測試可注入假的
 */
export async function resolveJobMedia(
  job: JobMediaInput,
  assetKind: (
    url: string
  ) => Promise<'image' | 'video' | 'unknown'> = getMediaAssetKind
): Promise<ResolvedJobMedia> {
  const list: string[] = [];
  const push = (u: string | null | undefined) => {
    if (u && u.trim() && !list.includes(u.trim())) list.push(u.trim());
  };

  // ── 1. media_urls（配圖主體）──
  for (const u of job.media_urls ?? []) push(u);

  // ── 2. media_url 當配圖的 fallback（但影片不算）──
  const mediaUrl = job.media_url ?? null;
  const mediaPath = job.media_path ?? null;

  // 影片判定：media_path（本地路徑）優先看副檔名；media_url 要問 DB
  let video: string | null = null;
  if (mediaPath && mediaKindFromUrl(mediaPath) === 'video') {
    video = mediaPath;
  } else if (mediaUrl) {
    const kind = await assetKind(mediaUrl);
    if (kind === 'video') {
      video = mediaUrl;
    }
  }

  // 不是影片 → 可當配圖（media_urls 為空時的 fallback）
  if (!video && list.length === 0) {
    push(mediaUrl);
  }

  // ── 3. QR Code 一律放最後 ──
  push(job.qr_code_url);

  return {
    images: list,
    video,
    imageCount: list.length,
    hasMedia: list.length > 0 || !!video,
  };
}

/**
 * 素材網址的型別（查 DB）。
 *
 * ⚠️ 對「有副檔名」的網址直接用副檔名判（不用查 DB）。
 * ⚠️ 對素材 route 網址 → 查 `social_media_assets.mime_type`。
 */
async function getMediaAssetKind(
  url: string | null | undefined
): Promise<'image' | 'video' | 'unknown'> {
  const kind = mediaKindFromUrl(url);
  if (kind !== 'unknown') return kind;

  const id = mediaAssetIdFromUrl(url);
  if (id == null) return 'unknown';

  const { getMediaAssetKind: lookup } = await import('./media-assets');
  return lookup(id);
}
