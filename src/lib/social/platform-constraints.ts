/**
 * ⭐ 2026-12-27：社群平台限制的**單一事實來源**（跨平台用）。
 *
 * 為什麼需要這個模組
 * ------------------
 * Isaac：「要注意不同平台的限制，比如字數，媒體等等的」
 *   「以最大公因數來建立」
 *
 * → 一鍵核准三平台時，內容必須**同時**滿足所有勾選平台的限制
 *   → 要取交集（最嚴的那個），不是各平台各發各的。
 *
 * 各平台限制（來源：官方文件 + 本機實測，見 skill goodland-product-facts）
 * ---------------------------------------------------------------------------
 * | 限制            | Threads | Facebook | Instagram |
 * |-----------------|---------|----------|-----------|
 * | 文字字元上限    | 500     | 2200     | 2200      |
 * | 圖片張數        | 2–20    | ≤10      | 2–20      |
 * | 影片長度        | 300s    | 90s      | 900s      |
 * | 影片大小        | 1GB     | —        | 300MB     |
 * | 必須有媒體      | 否      | 否       | **是**     |
 * | 輪播最少張數    | 2       | 1        | 2         |
 *
 * ⚠️ Threads 的 500 是**實測值**不是官方文件值（官方說「按 UTF-8 bytes」
 *    是錯的 → 照它實作中文貼文會被砍掉 2/3）。實測：中文 500 字 ✅、501 ❌。
 *    詳細見 src/lib/social/text-length.ts 的註解。
 *
 * ⚠️ 字元數是 **code points**（Array.from().length），不是 bytes、不是 grapheme。
 */

/** 支援的平台 */
export type SocialPlatform = 'threads' | 'facebook' | 'instagram';

export interface PlatformConstraint {
  /** 文字字元上限（code points） */
  maxCaptionChars: number;
  /** 圖片張數上限 */
  maxImages: number;
  /** 圖片張數下限（低於此 → 不會變成輪播，走單圖／純文字） */
  minImagesForCarousel: number;
  /** 影片長度上限（秒） */
  maxVideoSeconds: number;
  /** 影片大小上限（bytes），null = 無限制 */
  maxVideoBytes: number | null;
  /** 必須有媒體才能發 */
  requiresMedia: boolean;
  /** 純文字貼文可以發（沒有媒體時） */
  allowsTextOnly: boolean;
}

export const PLATFORM_CONSTRAINTS: Record<SocialPlatform, PlatformConstraint> = {
  threads: {
    maxCaptionChars: 500,
    maxImages: 20,
    minImagesForCarousel: 2,
    maxVideoSeconds: 300,
    maxVideoBytes: 1024 * 1024 * 1024,
    requiresMedia: false,
    allowsTextOnly: true,
  },
  facebook: {
    maxCaptionChars: 2200,
    maxImages: 10,
    minImagesForCarousel: 1,
    maxVideoSeconds: 90,
    maxVideoBytes: null,
    requiresMedia: false,
    allowsTextOnly: true,
  },
  instagram: {
    maxCaptionChars: 2200,
    maxImages: 20,
    minImagesForCarousel: 2,
    maxVideoSeconds: 900,
    maxVideoBytes: 300 * 1024 * 1024,
    requiresMedia: true,
    allowsTextOnly: false,
  },
};

/** 所有平台（未來新增平台時放這裡，intersection 會自動納入） */
export const ALL_PLATFORMS: SocialPlatform[] = [
  'threads',
  'facebook',
  'instagram',
];

/**
 * ⭐ 求「最大公因數」：所有勾選平台的**交集**限制。
 *
 * ⚠️ 這是「保守取最嚴」的意思：
 *   - 字元上限 → 取**最小**（Threads 500 最嚴）
 *   - 圖片張數 → 取**最小**上限（FB 10 最嚴）、**最大**下限（IG/TH 2 最嚴）
 *   - 必須有媒體 → 只要有一個平台需要 → 整組就需要（IG 勾選時）
 *   - 影片長度 → 取**最小**（FB 90s 最嚴）
 *   - 影片大小 → 取**最小**非 null（IG 300MB 最嚴）
 *
 * → 一則內容在群組核准前，先用這個交集限制檢查 → 三平台都不會爆。
 */
export function intersectionConstraints(
  platforms: SocialPlatform[]
): PlatformConstraint {
  const list = platforms.filter((p) => PLATFORM_CONSTRAINTS[p]);
  if (list.length === 0) {
    // 沒勾任何平台 → 用所有平台的最嚴限制（寧可擋住也不要漏）
    return intersectionConstraints(ALL_PLATFORMS);
  }

  const cs = list.map((p) => PLATFORM_CONSTRAINTS[p]);

  return {
    maxCaptionChars: Math.min(...cs.map((c) => c.maxCaptionChars)),
    maxImages: Math.min(...cs.map((c) => c.maxImages)),
    minImagesForCarousel: Math.max(...cs.map((c) => c.minImagesForCarousel)),
    maxVideoSeconds: Math.min(...cs.map((c) => c.maxVideoSeconds)),
    maxVideoBytes:
      cs.every((c) => c.maxVideoBytes === null)
        ? null
        : Math.min(
            ...cs
              .map((c) => c.maxVideoBytes ?? Number.POSITIVE_INFINITY)
              .filter((n) => Number.isFinite(n))
          ),
    requiresMedia: cs.some((c) => c.requiresMedia),
    allowsTextOnly: cs.every((c) => c.allowsTextOnly),
  };
}

/**
 * 檢查一則內容是否符合「最大公因數」限制。
 *
 * @param caption     貼文文字（乾淨的，不含 marker）
 * @param mediaUrls   媒體網址清單
 * @param platforms   勾選的平台
 * @returns { ok, reason?, details }
 */
export function checkGroupConstraints(
  caption: string,
  mediaUrls: string[] | null | undefined,
  platforms: SocialPlatform[]
): {
  ok: boolean;
  reason?: string;
  /** 各項限制的實際值（給 UI 顯示） */
  details: {
    maxCaptionChars: number;
    captionChars: number;
    maxImages: number;
    imageCount: number;
    requiresMedia: boolean;
    platforms: SocialPlatform[];
  };
} {
  const c = intersectionConstraints(platforms);
  const chars = Array.from(caption ?? '').length;
  const urls = (mediaUrls ?? []).filter(
    (u) => typeof u === 'string' && u.trim() !== ''
  );

  const details = {
    maxCaptionChars: c.maxCaptionChars,
    captionChars: chars,
    maxImages: c.maxImages,
    imageCount: urls.length,
    requiresMedia: c.requiresMedia,
    platforms,
  };

  if (chars > c.maxCaptionChars) {
    return {
      ok: false,
      reason:
        `文字 ${chars} 字，超過勾選平台的共同上限 ${c.maxCaptionChars} 字` +
        `（${platforms.map((p) => PLATFORM_CONSTRAINTS[p].maxCaptionChars + ' 字').join(' / ')}）`,
      details,
    };
  }

  if (urls.length > c.maxImages) {
    return {
      ok: false,
      reason: `媒體 ${urls.length} 個，超過勾選平台的共同上限 ${c.maxImages} 個` +
        `（${platforms.map((p) => PLATFORM_CONSTRAINTS[p].maxImages + ' 個').join(' / ')}）`,
      details,
    };
  }

  if (c.requiresMedia && urls.length === 0) {
    const need = platforms.filter((p) => PLATFORM_CONSTRAINTS[p].requiresMedia);
    return {
      ok: false,
      reason: `${need.join(' / ')} 需要媒體（圖片或影片），目前沒有`,
      details,
    };
  }

  return { ok: true, details };
}
