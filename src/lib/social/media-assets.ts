/**
 * 社群審核台：素材儲存（圖片 + 影片）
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
 *   GET /api/social/media/<id>  →  回傳媒體 bytes
 * 網址形如：
 *   https://goodland-food.vercel.app/api/social/media/42
 * 這是**公開**網址（Meta 端要自己去抓圖，所以不能擋在 admin session 後面）。
 *
 * 🔴 公開 route 的安全邊界（不可放寬）
 *   - 只接受白名單 MIME（圖片：jpeg/png/webp/gif；影片：mp4）
 *   - 檔案大小上限（圖片 8MB = Threads 官方上限；影片另設）
 *   - 回應帶 `X-Content-Type-Options: nosniff`
 *     → 就算有人塞 HTML，也不能被瀏覽器當成網頁執行
 *   - 不用原始檔名組網址（只用 id）→ 無路徑穿越
 *
 * ⭐ 2026-12-26：加上影片支援。
 *   Isaac 要求審核台要能「替換 / 刪除影片」。
 *   影片**不當配圖**（不進 media_urls、不排序），
 *   但可以被單獨替換或移除 —— 那是草稿的 media_url 欄位。
 */

import { pool } from '@/lib/db';

/** 允許的圖片 MIME 白名單。 */
export const ALLOWED_IMAGE_MIME = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

/** 允許的影片 MIME 白名單。 */
export const ALLOWED_VIDEO_MIME = ['video/mp4'] as const;

export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME)[number];
export type AllowedVideoMime = (typeof ALLOWED_VIDEO_MIME)[number];
export type AllowedMediaMime = AllowedImageMime | AllowedVideoMime;

/** 單檔大小上限（Threads 官方圖片上限 8MB）。 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * 影片大小上限。
 *
 * ⚠️ 影片比圖片大很多。Threads/Facebook 對影片沒有 8MB 這種小上限，
 *    但 Neon 的單欄是 bytea（上限 ~1GB）→ 這裡設一個務實的 50MB 閘門，
 *    避免單筆素材塞爆資料庫。
 *    Facebook 官方影片上限是 4GB，但實務上 50MB 對短影音綽綽有餘。
 */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

/** 檔案副檔名 → MIME 的對應（給沒有 content-type 的上傳）。 */
const EXT_TO_MIME: Record<string, AllowedMediaMime> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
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
  // ⭐ 2026-12-28：軟關閉（soft-close）欄位
  //   ⚠️ 素材表原本是「INSERT-only」→ 沒有任何方法能把沒用的素材從素材庫拿掉。
  //   ⚠️ 甘田紅線：一律 UPDATE + soft-close，禁止 DELETE → 加 disabled_at / disabled_reason。
  //   → 素材庫列表與出圖 route 都只取 disabled_at IS NULL。
  await pool.query(
    `ALTER TABLE social_media_assets
       ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ`
  );
  await pool.query(
    `ALTER TABLE social_media_assets
       ADD COLUMN IF NOT EXISTS disabled_reason TEXT`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_social_media_assets_disabled
       ON social_media_assets (disabled_at)
       WHERE disabled_at IS NOT NULL`
  );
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
export function mimeFromFilename(filename: string): AllowedMediaMime | null {
  const m = /\.([a-z0-9]+)$/i.exec(filename.trim());
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return EXT_TO_MIME[ext] ?? null;
}

/**
 * 嗅探媒體真實型別（看 magic number，不看副檔名）。
 *
 * 為什麼要 sniff：使用者可以上傳副檔名是 .png 但內容是 HTML 的檔案。
 * 就算我們設定了 Content-Type，瀏覽器與 Meta 的抓取端仍可能 sniff 內容。
 * → 用 magic number 判斷「這真的是不是圖片／影片」，不是就拒收。
 *
 * ⭐ 2026-12-26：加上影片（mp4）。
 *   MP4 的 ftyp box 在檔頭第 4–7 個位元組是 "ftyp"，
 *   第 8–11 個位元組是品牌（isom / mp42 / mp41 / qt  等）。
 */
export function sniffMediaType(buf: Buffer): AllowedMediaMime | null {
  if (buf.length < 12) return null;

  // MP4 / QuickTime：offset 4 = "ftyp"
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video/mp4';
  }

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

/**
 * 舊名相容（有些地方用 sniffImageType）。
 * @deprecated 用 sniffMediaType —— 它也會認影片。
 */
export const sniffImageType = sniffMediaType;

export interface SaveAssetInput {
  filename: string;
  mimeType: AllowedMediaMime;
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
    throw new Error('媒體內容為空');
  }
  if (input.data.length > MAX_VIDEO_BYTES) {
    throw new Error(
      `檔案超過 ${Math.floor(MAX_VIDEO_BYTES / 1024 / 1024)}MB 上限`
    );
  }

  // 用 sniff 結果覆蓋宣稱的型別 → 副檔名說了算不算數
  const sniffed = sniffMediaType(input.data);
  if (!sniffed) {
    throw new Error(
      '檔案不是可辨識的媒體格式（圖片：jpg / png / webp / gif；影片：mp4）'
    );
  }
  if (sniffed.startsWith('image/') && input.data.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `圖片超過 ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限（Threads 限制 8MB）`
    );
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
    `SELECT id, filename, mime_type, data FROM social_media_assets
      WHERE id = $1 AND disabled_at IS NULL`,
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

/**
 * ⭐ 2026-12-28：查素材的真正型別（圖片 or 影片）。
 *
 * 為什麼需要
 * ----------
 * 素材的公開網址是 `/api/social/media/<id>` —— **沒有副檔名**。
 * → 只看副檔名會把影片誤判成圖片（實測踩過好幾次）。
 * → 這裡查 `social_media_assets.mime_type` 拿真正的型別。
 *
 * @returns 'image' | 'video' | 'unknown'
 */
export async function getMediaAssetKind(
  id: number
): Promise<'image' | 'video' | 'unknown'> {
  await ensureMediaAssetTable();
  const { rows } = await pool.query(
    `SELECT mime_type FROM social_media_assets
      WHERE id = $1 AND disabled_at IS NULL`,
    [id]
  );
  if (!rows.length) return 'unknown';
  const mime = String(rows[0].mime_type ?? '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  return 'unknown';
}

/**
 * ⭐ 2026-12-28：軟關閉（soft-close）一筆素材。
 *
 * 為什麼需要
 * ----------
 * 素材表原本是 **INSERT-only**（沒有任何移除機制）→ 測試殘留、
 * 誤上傳的素材會永遠留在素材庫裡干擾選圖。
 *
 * ⚠️ 甘田紅線：**一律 UPDATE + soft-close，禁止 DELETE**
 *    → 只加 `disabled_at` / `disabled_reason`，資料本體保留（稽核軌跡）。
 *    → 素材庫列表與出圖 route 都會跳過 `disabled_at IS NOT NULL` 的素材。
 *
 * ⚠️ 不會動到 `social_publish_jobs`（草稿仍可能引用已軟關閉的素材）
 *    → 那些草稿的媒體網址會 404 → 發布時會失敗 → 這是刻意的：
 *      要嘛換掉素材，要嘛把草稿軟關閉，不能讓錯誤被掩蓋。
 *
 * @param id     素材 id
 * @param reason 原因（寫進 disabled_reason，要可追溯）
 * @param by     執行者識別
 */
export async function disableMediaAsset(
  id: number,
  reason: string,
  by = 'secretary'
): Promise<{ ok: boolean; reason?: string }> {
  await ensureMediaAssetTable();

  // 仍被草稿引用的素材 → 不允許關閉（避免靜默弄壞別的草稿）
  const { rows } = await pool.query(
    `SELECT id, platform, status
       FROM social_publish_jobs
      WHERE status IN ('draft', 'approved', 'publishing')
        AND (media_url LIKE $1 OR media_urls::text LIKE $1 OR qr_code_url LIKE $1)
      LIMIT 5`,
    [`%/api/social/media/${id}%`]
  );
  if (rows.length > 0) {
    return {
      ok: false,
      reason: `素材 #${id} 仍被 ${rows.length} 筆未發布草稿引用（${rows
        .map((r) => `#${r.id} ${r.platform}/${r.status}`)
        .join('、')}）→ 先換掉或軟關閉那些草稿`,
    };
  }

  const { rows: updated } = await pool.query(
    `UPDATE social_media_assets
        SET disabled_at = NOW(),
            disabled_reason = $2
      WHERE id = $1 AND disabled_at IS NULL
      RETURNING id`,
    [id, `${reason}（by ${by}）`]
  );
  if (updated.length === 0) {
    return { ok: false, reason: `素材 #${id} 不存在或已被軟關閉` };
  }
  return { ok: true };
}
