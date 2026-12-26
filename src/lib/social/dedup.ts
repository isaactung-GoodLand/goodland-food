/**
 * 貼文／回應去重（duplicate guard）
 *
 * ⭐ 2026-12-26 新增（Isaac 指示：「在貼文及回應前先確認是否已貼過」）。
 *
 * 為什麼需要
 * ----------
 * 甘田的內容來源有四條路徑會重複送出同一則內容：
 *   1. 內容池每天被排程抽（threads-daily-schedule.ts）
 *   2. 週五批次產生下週內容 → 與每日排程可能抽到同一則
 *   3. 回覆鏈（90 秒自回串 + 30 分鐘再回）→ 與主貼或彼此重疊
 *   4. 人工重跑 dispatcher / 手動重貼
 *
 * → 社群平台對重複內容有降權機制（Threads 實測：一天超過 3 則會被判定垃圾內容，
 *   掉 67%）→ 重複不只是難看，會直接傷帳號。
 *
 * 三層防護
 * --------
 * 1. **內容簽章（content signature）** — 正規化文字 + 媒體清單 → SHA256
 *    → 用來判斷「這則內容是不是同一則」。
 * 2. **建立 draft 前擋** — `findExistingJobBySignature()`
 *    → 已有相同簽章的 job 就不要再建立。
 * 3. **發布前擋（對帳號實際貼文）** — `checkAlreadyPublished()`
 *    → 抓該帳號最近的貼文，逐一比對簽章 → 真的已經發過就不發。
 *    ⚠️ 這一層是必要的：就算 DB 沒有紀錄（例如別的機器建立的），
 *       平台上已經貼過了就不該再貼。
 *
 * ⚠️ 紅線：這裡只做「查詢與比對」，不刪任何資料。
 */

import { createHash } from 'node:crypto';
import { pool } from '@/lib/db';

/**
 * 正規化文字，讓「只有空白/標點/大小寫不同」的內容視為同一則。
 *
 * ⚠️ 不能太寬鬆 —— 不同文案只差一個字就不算重複，會誤擋正常內容。
 * 這裡只做：去 marker、去多餘空白、統一大小寫與全形空白。
 */
export function normalizeCaption(caption: string | null | undefined): string {
  if (!caption) return '';
  return (
    caption
      // 去掉草稿 marker（[TH] / [FB] / [IG] 等）
      .replace(/\[[A-Z]{2,4}\]/g, ' ')
      // 全形空格、換行、tab → 一般空白
      .replace(/[\s　]+/g, ' ')
      // 去頭尾空白
      .trim()
      .toLowerCase()
  );
}

/**
 * 媒體清單正規化：排序（順序不影響是不是同一則），去重。
 */
export function normalizeMediaList(
  mediaUrls: string[] | null | undefined,
  mediaUrl?: string | null
): string[] {
  const list = Array.isArray(mediaUrls) && mediaUrls.length > 0 ? mediaUrls : [];
  const all = list.length > 0 ? list : mediaUrl ? [mediaUrl] : [];
  return Array.from(
    new Set(
      all
        .filter((u): u is string => typeof u === 'string' && u.trim() !== '')
        // 去掉 query string（?v=2 這種不影響是不是同一張圖）
        .map((u) => u.split('?')[0].trim())
    )
  ).sort();
}

/**
 * 計算內容簽章。
 *
 * @param caption 文案
 * @param mediaUrls 媒體清單（多圖）
 * @param mediaUrl 單圖（media_urls 沒有時用這個）
 * @returns SHA256 hex
 */
export function computeContentSignature(
  caption: string | null | undefined,
  mediaUrls?: string[] | null,
  mediaUrl?: string | null
): string {
  const text = normalizeCaption(caption);
  const media = normalizeMediaList(mediaUrls, mediaUrl);
  const payload = JSON.stringify({ text, media });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * 內容簽章的**短版** —— 存進 DB 當索引用（完整 64 hex 太長，只留前 16 足夠）。
 */
export function shortSignature(signature: string): string {
  return signature.slice(0, 16);
}

/**
 * 在既有 job 中找相同簽章的。
 *
 * ⚠️ 只比對「**真正排得出來**」的狀態：
 *   - `draft` / `approved` / `published` → 算重複（這三種會真的發出去）
 *   - `rejected` / `cancelled` / `needs_review` / `failed` → **不算**
 *
 * 為什麼 rejected / needs_review / failed 不算：
 *   - `rejected`：Isaac 退掉的內容本來就該能再改再排（否則退掉 = 永久廢棄）
 *   - `needs_review` / `failed`：這些是**卡住等處理**的，不是「已排定的內容」
 *     → 把它們算成重複，會讓同一則內容永遠無法重新排入（實測踩到：
 *        測試用固定 target `PENDING_OAUTH` + 固定 caption → 撞到上一輪的
 *        needs_review 殘留 → 測試直接失敗）
 *   - 而且測試會大量建立相同佔位內容 → 算太寬會讓測試之間互相干擾
 *     （實測 47 筆「測試佔位 target」）
 *
 * ⚠️ 佔位 target（PENDING_ 等）本來就發不出去 → 去重擋不擋都無妨，
 *    但「正式帳號」的重複必須擋 → 這裡比對的是 target_account_id，
 *    所以不同帳號的相同內容互不影響（同文案可以在不同帳號各發一次）。
 *
 * @param excludeJobId 排除自己（更新既有 job 時會用到）
 */
export async function findExistingJobBySignature(
  platform: string,
  targetAccountId: string,
  signature: string,
  excludeJobId?: number | null
): Promise<{
  id: number;
  status: string;
  content_id: string | null;
  permalink: string | null;
  published_at: string | null;
} | null> {
  const short = shortSignature(signature);
  const { rows } = await pool.query(
    `SELECT id, status, content_id, permalink, published_at
       FROM social_publish_jobs
      WHERE platform = $1
        AND target_account_id = $2
        AND content_signature = $3
        AND ($4::int IS NULL OR id <> $4::int)
        AND status IN ('draft','approved','published')
      ORDER BY id DESC
      LIMIT 1`,
    [platform, targetAccountId, short, excludeJobId ?? null]
  );
  return rows[0] ?? null;
}

/**
 * ⭐ 發布前對帳號實際貼文去重。
 *
 * 抓該帳號最近的貼文，算它們的簽章，比對是否已經貼過。
 *
 * ⚠️ 這是「貼文及回應前先確認是否已貼過」的最後一道牆：
 *    DB 沒紀錄 ≠ 平台上沒貼過（例如別的機器、或人工在後台發的）。
 *
 * @param caption 要發的文案
 * @param mediaUrls 要發的媒體
 * @param fetchRecentPosts 取該帳號最近貼文的函式（由呼叫端注入，方便測試）
 * @returns true = 已經貼過（應該跳過）
 */
export async function checkAlreadyPublished(
  caption: string | null | undefined,
  mediaUrls: string[] | null | undefined,
  mediaUrl: string | null | undefined,
  fetchRecentPosts: (limit: number) => Promise<
    Array<{ text?: string | null; mediaUrls?: string[] | null }>
  >
): Promise<{ duplicate: boolean; matched?: { text?: string | null } }> {
  const target = computeContentSignature(caption, mediaUrls, mediaUrl);
  let posts: Array<{ text?: string | null; mediaUrls?: string[] | null }>;
  try {
    posts = await fetchRecentPosts(50);
  } catch {
    // 抓不到就當無法驗證 → 不要擋（避免因為 API 問題漏發）
    return { duplicate: false };
  }
  if (!Array.isArray(posts) || posts.length === 0) {
    return { duplicate: false };
  }
  for (const p of posts) {
    const sig = computeContentSignature(p.text, p.mediaUrls, null);
    if (sig === target) {
      return { duplicate: true, matched: { text: p.text } };
    }
  }
  return { duplicate: false };
}
