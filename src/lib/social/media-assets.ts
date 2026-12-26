/**
 * 社群審核台：圖片素材儲存
 *
 * 為什麼圖片存 Neon 而不是 public/ 或 Vercel Blob
 * ---------------------------------------------
 * 1. `public/` 是 build-time 靜態檔 → Vercel 部署後 runtime 寫不進去。
 *    Isaac 要「在後台直接換圖」就必須有 runtime 可寫的儲存。
 * 2. 本專案沒有 Vercel Blob / S3 憑證 → 不能依賴外部服務。
 * 3. Neon 單欄可存 1MB+（實測 1MB bytea 寫入成功）；
 *    社群配圖 1024×1024 實測 180–450KB，夠用。
 *
 * 對外怎麼取圖
 * ------------
 * 素材本體不放 public/，而是走一支 route：
 *   GET /api/social/media/<id>  →  回傳 image bytes
 * 網址形如：
 *   https://goodland-food.vercel.app/api/social/media/42
 * 這是**公開**網址（Meta 端要自己去抓圖，所以不能擋在 admin session 後面）。
 *
 * 🔴 公開 route 的安全邊界（不可放寬）
 *   - 只接受 image/* 的白名單 MIME（jpeg/png/webp/gif）
 *   - 檔案大小上限 8MB（Threads 官方圖片上限）
 *   - 回應帶 `X-Content-Type-Options: nosniff`
 *     → 就算有人塞 HTML，也不能被瀏覽器當成網頁執行
 *   - 不用原始檔名組網址（只用 id）→ 無路徑穿越
 */

import { pool } from '@/lib/db';

/** 允許的圖片 MIME 白名單。 */
export const ALLOWED_IMAGE_MIME = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

/** 單檔大小上限（Threads 官方圖片上限 8MB）。 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** 檔案副檔名 → MIME 的對應（給沒有 content-type 的上傳）。 */
const EXT_TO_MIME: Record<string, AllowedImageMime> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** 確保素材表存在（冪等）。 */
export async function ensureMediaAssetTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_media_assets (
      id          SERIAL      PRIMARY KEY,
      filename    TEXT        NOT NULL,
      mime_type   TEXT        NOT NULL,
      size_bytes  INTEGER     NOT NULL DEFAULT 0,
      data        BYTEA       NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_media_assets_created
       ON social_media_assets (created_at)`
  );
}

/**
 * 從副檔名推測 MIME（僅作 fallback）。
 *
 * ⚠️ 真正的判定權重交給 sniffImageType()（看 magic number）。
 *    副檔名只是在上傳端沒給 content-type 時的線索。
 */
export function mimeFromFilename(filename: string): AllowedImageMime | null {
  const m = /\.([a-z0-9]+)$/i.exec(filename.trim());
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return EXT_TO_MIME[ext] ?? null;
}

/**
 * 嗅探圖片真實型別（看 magic number，不看副檔名）。
 *
 * 為什麼要 sniff：使用者可以上傳副檔名是 .png 但內容是 HTML 的檔案。
 * 就算我們設定了 Content-Type，瀏覽器與 Meta 的抓取端仍可能 sniff 內容。
 * → 用 magic number 判斷「這真的是不是圖片」，不是圖片就拒收。
 */
export function sniffImageType(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: "GIF87a" / "GIF89a"
  const gif = buf.subarray(0, 6).toString('ascii');
  if (gif === 'GIF87a' || gif === 'GIF89a') {
    return 'image/gif';
  }
  // WEBP: "RIFF" .... "WEBP"
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface SaveAssetInput {
  filename: string;
  mimeType: AllowedImageMime;
  data: Buffer;
}

export interface SavedAsset {
  id: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * 存一張圖片素材。
 *
 * ⚠️ 一律 INSERT，不做 DELETE（甘田紅線：保留稽核軌跡）。
 */
export async function saveMediaAsset(
  input: SaveAssetInput
): Promise<SavedAsset> {
  await ensureMediaAssetTable();

  if (input.data.length === 0) {
    throw new Error('圖片內容為空');
  }
  if (input.data.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `圖片超過 ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限（Threads 限制 8MB）`
    );
  }

  // 用 sniff 結果覆蓋宣稱的型別 → 副檔名說了算不算數
  const sniffed = sniffImageType(input.data);
  if (!sniffed) {
    throw new Error('檔案不是可辨識的圖片格式（jpg / png / webp / gif）');
  }

  const { rows } = await pool.query(
    `INSERT INTO social_media_assets (filename, mime_type, size_bytes, data)
     VALUES ($1, $2, $3, $4)
     RETURNING id, filename, mime_type, size_bytes`,
    [
      input.filename.slice(0, 200),
      sniffed,
      input.data.length,
      input.data,
    ]
  );
  const r = rows[0];
  return {
    id: Number(r.id),
    filename: String(r.filename),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
  };
}

export interface MediaAsset {
  id: number;
  filename: string;
  mimeType: string;
  data: Buffer;
}

/** 取一張素材（含本體）。 */
export async function getMediaAsset(id: number): Promise<MediaAsset | null> {
  await ensureMediaAssetTable();
  const { rows } = await pool.query(
    `SELECT id, filename, mime_type, data FROM social_media_assets WHERE id = $1`,
    [id]
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: Number(r.id),
    filename: String(r.filename),
    mimeType: String(r.mime_type),
    data: Buffer.isBuffer(r.data) ? r.data : Buffer.from(r.data),
  };
}

/**
 * 素材的公開網址。
 *
 * ⚠️ 依賴站台自己的公開網域。Vercel 部署的正式站是
 *    goodland-food.vercel.app（見 src/lib/company-facts.ts 的 SITE_URL_APP）。
 */
export function mediaAssetUrl(id: number, baseUrl?: string): string {
  const base =
    baseUrl ??
    process.env.NEXT_PUBLIC_SITE_BASE_URL ??
    'https://goodland-food.vercel.app';
  return `${base.replace(/\/$/, '')}/api/social/media/${id}`;
}
