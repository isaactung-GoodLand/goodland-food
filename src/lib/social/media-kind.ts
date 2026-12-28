/**
 * 媒體型別判斷的**單一事實來源**
 *
 * ⭐ 2026-12-28 新增（修「貼文沒法加圖片／影片」的連串 bug）
 *
 * 為什麼需要這個模組
 * ------------------
 * 甘田的素材有**兩種**公開網址形態：
 *
 *   1. 有副檔名：https://goodland-food.vercel.app/threads/culture_c1.jpg
 *   2. **沒有副檔名**：https://goodland-food.vercel.app/api/social/media/12
 *      （素材存在 Neon 的 bytea，公開出圖 route「用 id 不用檔名」）
 *
 * 🔴 舊 bug：所有「是不是影片」的判斷都只看**副檔名**：
 *    `/\.(mp4|mov|m4v|webm)(\?|$)/i.test(url)`
 *
 *    → 第 2 種網址（沒有副檔名）**永遠判斷成圖片** →
 *      - 影片草稿的 `media_url` 同步時被清成 null → **影片被刪掉**
 *      - dispatcher 把影片當圖片送 → Threads/IG 直接拒收
 *      - 審核台把影片顯示成空白方塊（`<img src="...mp4">` 永遠載不進）
 *
 * → 這裡提供**一個**判斷函式，所有地方都用它。
 *
 * 判斷方式（兩者皆可）
 * -------------------
 * 1. **副檔名**：.mp4 / .mov / .m4v / .webm
 * 2. **素材 route 路徑**：`/api/social/media/<id>`
 *    ⚠️ 這一條只能判「是不是素材」，不能判圖片還是影片（因為都沒有副檔名）
 *    → 所以需要**查 DB** 才知道型別 → 見 `resolveMediaKind()`。
 */

/** 影片副檔名（不含點） */
const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'webm'];

/** 圖片副檔名（不含點） */
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

/** 素材公開出圖 route 的路徑樣式（用 id 不用檔名 → 沒有副檔名） */
const MEDIA_ASSET_PATH = /\/api\/social\/media\/\d+(?:[/?#]|$)/i;

export type MediaKind = 'image' | 'video' | 'unknown';

/** 取出網址的副檔名（小寫、無點）；沒有副檔名回 null */
function extOf(url: string): string | null {
  // 去掉 query / hash 再取副檔名
  const clean = url.split('#')[0].split('?')[0];
  const m = /\.([a-z0-9]+)$/i.exec(clean);
  return m ? m[1].toLowerCase() : null;
}

/**
 * 這個網址是不是「素材 route 的網址」（沒有副檔名，型別要查 DB 才知道）。
 */
export function isMediaAssetUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return MEDIA_ASSET_PATH.test(url);
}

/**
 * 判斷媒體型別 —— **單一事實來源**。
 *
 * ⚠️ 對「素材 route 網址」（沒有副檔名）只能回 'unknown'，
 *    因為那個網址可能是圖片也可能是影片 → 要用 `resolveMediaKind()` 查 DB。
 */
export function mediaKindFromUrl(
  url: string | null | undefined
): MediaKind {
  if (!url) return 'unknown';
  const ext = extOf(url);
  if (ext) {
    if (VIDEO_EXTS.includes(ext)) return 'video';
    if (IMAGE_EXTS.includes(ext)) return 'image';
  }
  return 'unknown';
}

/**
 * 是不是影片（**只靠網址**判斷）。
 *
 * ⚠️ 這是「快速判斷」：對沒有副檔名的素材網址會回 false（= 當圖片）。
 *    真的需要區分圖片／影片時，用 `resolveMediaKind()`（查 DB）。
 *
 * 用途：同步 media_url 這種「不能刪掉影片」的保護性判斷。
 */
export function isVideoAssetUrl(url: string | null | undefined): boolean {
  return mediaKindFromUrl(url) === 'video';
}

/**
 * 是不是圖片（**只靠網址**判斷）。
 *
 * ⚠️ 素材 route 網址（沒有副檔名）→ 回 false。
 */
export function isImageAssetUrl(url: string | null | undefined): boolean {
  return mediaKindFromUrl(url) === 'image';
}

/**
 * 查 DB 解析素材的真正型別。
 *
 * 為什麼需要：素材存在 `social_media_assets.mime_type`，
 *   但網址 `/api/social/media/<id>` 本身看不出是圖片還是影片。
 *   → 審核台要正確顯示「影片不當配圖」、dispatcher 要選對發布路徑，
 *     都必須知道真實型別。
 *
 * @param url     素材網址（/api/social/media/<id>）
 * @param lookup  由呼叫端注入的查表函式（避免這裡直接相依 @/lib/db）
 * @returns 'image' | 'video' | 'unknown'
 */
export async function resolveMediaKind(
  url: string | null | undefined,
  lookup: (id: number) => Promise<{ mime_type: string } | null>
): Promise<MediaKind> {
  const kind = mediaKindFromUrl(url);
  if (kind !== 'unknown') return kind;

  const id = mediaAssetIdFromUrl(url);
  if (id == null) return 'unknown';

  try {
    const row = await lookup(id);
    if (!row) return 'unknown';
    const mime = String(row.mime_type ?? '').toLowerCase();
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('image/')) return 'image';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * 從素材網址取出素材 id；不是素材網址回 null。
 */
export function mediaAssetIdFromUrl(
  url: string | null | undefined
): number | null {
  if (!url) return null;
  const m = /\/api\/social\/media\/(\d+)(?:[/?#]|$)/i.exec(url);
  if (!m) return null;
  const id = Number.parseInt(m[1], 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}
