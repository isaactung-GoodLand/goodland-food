/**
 * 社群發布 dispatcher — 真正去跑佇列的執行器
 *
 * 為什麼需要這一支
 * --------------
 * queue.ts 只是一個「資料表 + 狀態機」,approve/reject route 只做人工核准。
 * 如果沒有 dispatcher,approved 的 job 會永遠卡在 approved 沒有人送出。
 * 這支模組就是那個「有人去跑」的東西。
 *
 * 流程
 * ----
 *   ensurePublishTable()
 *     → claimDue(limit)          // 只會拿到 approved 的(核心安全閘門在 queue 裡)
 *       → 逐筆處理(每一筆都包 try/catch,單筆失敗不影響其他筆)
 *         → 檢查 token / target id / 媒體來源 / 影片規格
 *           → 呼叫對應平台的 publish* 函式
 *             → ok      → markPublished(id, contentId, permalink)
 *             → 失敗     → markFailed(id, error, retryable)
 *                          不可重試者由 markFailed 轉 needs_review
 *
 * ⚠️ 核心安全性質
 *    dispatcher 只會拿到 approved 的 job(draft 絕不會被取到),
 *    所以「未經人工核准的內容不可能被送出去」這個保證在這裡同樣成立。
 *
 * Token / 目標帳號
 * ---------------
 * 一律從環境變數讀取,程式碼裡不寫死任何 token 值。
 * 找不到時回 null,該筆 job 直接轉 needs_review(不可重試),
 * 因為「設定沒有 token」重跑一百次結果都一樣。
 *
 * 環境變數對照
 *   Facebook : META_PAGE_TOKEN     → FB_PAGE_ACCESS_TOKEN
 *              META_PAGE_ID        → FB_PAGE_ID
 *   Instagram: META_IG_TOKEN       → FB_PAGE_ACCESS_TOKEN(IG 用 Page token 也行)
 *              META_IG_ID          → IG_ACCOUNT_ID
 *
 * ⚠️ 2026-12-26 教訓（IG 開通時踩到）：
 *   FB 與 IG 的 token **不能混用**。
 *   IG 用的是 SYSTEM_USER token（scope 只有 instagram_*），
 *   把它寫進 FB_PAGE_ACCESS_TOKEN 會讓 FB 的 pages_manage_posts 失效。
 *   → FB 用 FB_PAGE_ACCESS_TOKEN / META_PAGE_TOKEN（Page token）
 *   → IG 用 META_IG_TOKEN（IG User / System User token）
 *   兩個欄位分開存，不要互相覆蓋。
 *   Threads  : META_THREADS_TOKEN  → THREADS_ACCESS_TOKEN → FB_PAGE_ACCESS_TOKEN
 *              META_THREADS_ID     → THREADS_USER_ID
 *
 * job 自己的 target_account_id 優先於環境變數(queue schema 就是這樣設計的)。
 */

import { pool } from '@/lib/db';
// ⭐ 2026-12-26：貼文/回應前確認是否已貼過（兩層防護）
import { checkAlreadyPublished } from './dedup';
import { fetchRecentPosts } from './recent-posts';
import { scrubToken } from '@/lib/social/graph';
import {
  claimDue,
  claimImmediateReplies,
  ensurePublishTable,
  getJob,
  markFailed,
  markPublished,
  setNeedsReview,
  stripDraftMarker,
  type PublishJob,
  type SocialPlatform,
} from '@/lib/social/queue';
import { publishFacebookReel } from '@/lib/social/publish-facebook';
// ⭐ 2026-12-26：Facebook 圖文貼文（沒有影片時走這條）
import { publishFacebookFeed } from '@/lib/social/publish-facebook-feed';
import { publishInstagramReel } from '@/lib/social/publish-instagram';
// ⭐ 2026-12-26：Instagram 圖文貼文（單張圖片 / 輪播）
import { publishInstagramFeed } from '@/lib/social/publish-instagram-feed';
import { publishThreadsPost } from '@/lib/social/publish-threads';
// ⭐ 2026-12-26：發布後驗證（「貼文傳送之後必須檢查送的東西是不是都有在」）
import {
  expectedMediaForJob,
  verifyPublishedPost,
} from '@/lib/social/verify-published-post';
// ⭐ 2026-12-26：多圖輪播發布（CAROUSEL）
import { publishThreadsCarousel } from '@/lib/social/publish-threads-carousel';
// 🔴 2026-12-28：IG/FB 的自回覆走留言 API（不是發貼文）
import { publishComment } from '@/lib/social/publish-comment';
import { checkForPlatform, probeVideo } from '@/lib/social/video-spec';
// ⭐ 2026-12-26：目標帳號的單一事實來源（job 欄位優先，環境變數 fallback）
import {
  describeTargetAccount,
  PLATFORM_TARGET_SPEC,
  resolveTargetAccount,
} from '@/lib/social/target-account';
// ⭐ 2026-12-28：草稿媒體的單一事實來源（含 QR Code 附加 + 影片判定）
import { resolveJobMedia } from '@/lib/social/job-media';
// ⭐ 2026-12-26：DB 憑證（OAuth callback 寫入 → dispatcher 讀取）
import {
  getSocialCredential,
  isCredentialValid,
} from '@/lib/social/credential-db';

// ⚠️ 排程冪等 marker（[TH]）的剝除邏輯在 queue.ts（單一事實來源）。
//    這裡只做 re-export，方便既有呼叫端維持原來的 import 路徑。
export { stripDraftMarker };

// ─────────────────────────────────────────────────────────────
// 型別
// ─────────────────────────────────────────────────────────────

/** 發布結果的最小結構(三個 publisher 都符合這個形狀)。 */
export interface DispatchOutcome {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
}

export interface DispatchOptions {
  /** 只跑這個平台,不給就全部 */
  platforms?: SocialPlatform[];
  /** 一次最多處理幾筆 */
  limit?: number;
  /** 測試用:注入 token */
  tokens?: Partial<Record<SocialPlatform, string>>;
  /**
   * 只處理 target_account_id 符合此前綴的 job。
   *
   * 測試隔離用 —— 正式運作時不要設。
   */
  targetPrefix?: string;
  /**
   * ⭐ 2026-12-26：只處理這些 id 的 job。
   *
   * 測試隔離用 —— 正式運作時不要設。
   *
   * 為什麼需要：某些 case 要模擬「job 沒有 target_account_id」
   * （空字串），但空字串沒辦法用 targetPrefix 過濾 → 只能做全域取件，
   * 而全域取件會撈走正式站已核准排程的貼文（隱性地雷）。
   * 用 id 白名單把取件範圍鎖死，零風險。
   */
  onlyIds?: number[];
}

export interface DispatchResultItem {
  id: number;
  platform: SocialPlatform;
  ok: boolean;
  contentId: string | null;
  error: string | null;
}

export interface DispatchSummary {
  /** 實際處理的筆數(不含被平台篩選略過的) */
  claimed: number;
  published: number;
  failed: number;
  /** 最終會落到 needs_review 的筆數(setNeedsReview + 不可重試的失敗) */
  needsReview: number;
  results: DispatchResultItem[];
}

// ─────────────────────────────────────────────────────────────
// 環境變數對照表
// ─────────────────────────────────────────────────────────────

/** 各平台的 token 環境變數(依序 fallback) */
const TOKEN_ENV: Record<SocialPlatform, readonly string[]> = {
  facebook: ['META_PAGE_TOKEN', 'FB_PAGE_ACCESS_TOKEN'],
  // ⚠️ 2026-12-26：**移掉 FB_PAGE_ACCESS_TOKEN 這個 fallback**。
  //    IG 的 token 是 SYSTEM_USER 型（scope 只有 instagram_*），
  //    拿它當 FB token 會讓 pages_manage_posts 失效 —— 而且會悄悄覆蓋掉 FB 的 token。
  //    → IG 只認 META_IG_TOKEN（沒有就發不了，不要 fallback 到別人的 token）。
  instagram: ['META_IG_TOKEN'],
  // ⚠️ 2026-12-25：加上 THREADS_ACCESS_TOKEN —— credential-store 寫入的就是這個名稱。
  //    少了它，OAuth 授權後寫進去的 token 會讀不到（名稱對不上就等於沒寫）。
  threads: ['META_THREADS_TOKEN', 'THREADS_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN'],
};

/**
 * 各平台的目標帳號 id 環境變數(依序 fallback)
 *
 * ⚠️ 2026-12-26：這張表已搬到 `target-account.ts` 的 PLATFORM_TARGET_SPEC
 *    （單一事實來源）。這裡保留 re-export，避免既有呼叫端壞掉。
 */
export const ACCOUNT_ENV: Record<SocialPlatform, readonly string[]> = {
  facebook: PLATFORM_TARGET_SPEC.facebook.idEnvChain,
  instagram: PLATFORM_TARGET_SPEC.instagram.idEnvChain,
  threads: PLATFORM_TARGET_SPEC.threads.idEnvChain,
};

/** 一次最多處理幾筆的預設值 */
const DEFAULT_LIMIT = 5;

/** 一次最多處理幾筆的上限(避免一次打爆 Meta 額度) */
const MAX_LIMIT = 50;

// ─────────────────────────────────────────────────────────────
// Token / 目標帳號解析
// ─────────────────────────────────────────────────────────────

/**
 * 解析某個平台要用的 access token。
 *
 * 順序:注入的 token(測試用) → 環境變數 fallback 鏈。
 * 找不到回 null —— 呼叫端要把它當成 needs_review 處理,不該硬送出。
 */
export function resolveToken(
  platform: SocialPlatform,
  injected?: Partial<Record<SocialPlatform, string>>
): string | null {
  const provided = injected?.[platform];
  if (typeof provided === 'string' && provided.trim() !== '') {
    return provided.trim();
  }
  for (const key of TOKEN_ENV[platform] ?? []) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

/**
 * ⭐ 2026-12-26：解析 token 的完整版（DB 優先）。
 *
 * 判定順序
 *   1. 注入的 token（測試用，最高優先）
 *   2. DB 的 social_credentials（OAuth callback 寫進去的 ← 正常情況走這條）
 *   3. 環境變數 fallback 鏈（舊設定仍能跑）
 *
 * 為什麼 DB 優先於環境變數？
 *   Meta token 會過期、也會被重新授權換掉。
 *   DB 裡的是「最近一次授權」的結果 → 一定是當下最對的那個。
 *   環境變數是快照 → 可能過期。
 *
 * ⚠️ DB 讀不到時（例如本機沒 DATABASE_URL）→ 靜默 fallback 到環境變數，
 *    不讓整個 dispatcher 掛掉。
 */
export async function resolveTokenAsync(
  platform: SocialPlatform,
  injected?: Partial<Record<SocialPlatform, string>>,
  accountId?: string | null
): Promise<string | null> {
  const provided = injected?.[platform];
  if (typeof provided === 'string' && provided.trim() !== '') {
    return provided.trim();
  }

  try {
    const cred = await getSocialCredential(platform, 'publish', accountId ?? null);
    if (cred && isCredentialValid(cred)) {
      return cred.accessToken.trim();
    }
  } catch {
    // DB 讀不到 → 往下走環境變數
  }

  return resolveToken(platform, injected);
}

/**
 * 解析某個平台的目標帳號 id(Page id / IG id / Threads user id)。
 *
 * 只看環境變數;job 自己帶的 target_account_id 由呼叫端優先採用。
 */
export function getTargetAccountId(platform: SocialPlatform): string | null {
  for (const key of ACCOUNT_ENV[platform] ?? []) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// 內部工具
// ─────────────────────────────────────────────────────────────

/** 把錯誤物件轉成可存進 DB 的字串。 */
function toErrorString(e: unknown): string {
  if (e instanceof Error) return `[error] ${e.message}`.slice(0, 500);
  return `[error] ${String(e)}`.slice(0, 500);
}

/**
 * 把被平台篩選略過的 job 放回 approved。
 *
 * claimDue 是全域取件(FOR UPDATE SKIP LOCKED),不帶平台條件,
 * 所以指定 platforms 時會連帶取到別平台的 job。
 * 這些 job 必須放回去,否則會卡在 publishing 變成「失聯的工作」。
 *
 * attempts 同步減回去 —— 這筆根本沒被嘗試過,不該消耗重試額度。
 */
async function releaseClaim(id: number): Promise<void> {
  await pool.query(
    `UPDATE social_publish_jobs
        SET status = 'approved',
            attempts = GREATEST(attempts - 1, 0),
            updated_at = NOW()
      WHERE id = $1 AND status = 'publishing'`,
    [id]
  );
}

/**
 * 檢查影片規格(只在有本地檔案時能做)。
 *
 * IG/Threads 只能用公開 URL,Meta 端自己去抓 —— 本地沒有檔案就沒得檢查,
 * 這種情況交給 publisher 模組去做參數驗證。
 *
 * @returns null 代表通過;字串代表不通過的原因
 */
async function checkVideoSpec(
  job: PublishJob
): Promise<string | null> {
  if (!job.media_path) return null;
  const probe = await probeVideo(job.media_path);
  const result = checkForPlatform(probe, job.platform);
  if (result.ok) return null;
  const detail = (result.fatal.length ? result.fatal : result.issues).join('、');
  return `影片規格不符（${job.platform}）：${detail}`;
}

/** 依平台呼叫對應的 publisher。 */
export async function callPublisher(
  job: PublishJob,
  accountId: string,
  token: string
): Promise<DispatchOutcome> {
  // ⭐ 2026-12-28：媒體解析走**單一事實來源**（job-media.ts）。
  //
  //   這一步解決三個實測 bug：
  //   1. **QR Code 從來沒被加進去** → 產品篇的賣場 QR 不會出現在貼文裡
  //      （舊碼只讀 media_urls，沒讀 qr_code_url）
  //   2. **影片判定只看副檔名** → 素材 route（/api/social/media/<id>）沒副檔名
  //      → 影片被當圖片 → IG/Threads 直接拒收
  //   3. 圖片 fallback 的順序不一致（FB/IG/Threads 各寫一次）→ 漂移
  const media = await resolveJobMedia(job);
  const caption = stripDraftMarker(job.caption);

  // 🔴 2026-12-28：IG/FB 的**自回覆**走留言 API，不走「發貼文」路徑
  //
  //   為什麼要分流
  //   ------------
  //   自回覆是純文字、沒有媒體。若走「發貼文」路徑：
  //     - IG：`publishInstagramFeed()` 強制要圖片 → 純文字一定失敗
  //     - FB：會發成**獨立貼文**（垃圾串）
  //   → 2026-12-27 的 dual dispatcher race 就是這樣產生 25 則重複垃圾串。
  //
  //   → 所以：只要這筆是回覆（reply_to_job_id 有值）且平台是 IG/FB
  //     → 改用 POST /{id}/comments（留言）。
  //
  //   ⚠️ 主貼還沒發布 → 沒有 content_id 可留言 → 退回發貼文路徑（發成獨立貼文，
  //      但至少不會失敗；實務上主貼沒發就不該有回覆被取件）。
  if (job.reply_to_job_id && job.platform !== 'threads') {
    const parent = await getJob(job.reply_to_job_id);
    if (parent?.content_id) {
      const r = await publishComment({
        platform: job.platform as 'facebook' | 'instagram',
        objectId: parent.content_id,
        token,
        message: caption,
      });
      return {
        ok: r.ok,
        contentId: r.commentId,
        permalink: null,
        error: r.error,
        retryable: r.retryable,
      };
    }
  }

  if (job.platform === 'facebook') {
    // ⚠️ 2026-12-26：Facebook 有兩條路
    //
    //   有影片 → Reel（/video_reels，三段式上傳）
    //   沒影片 → 圖文貼文（/feed，文字 + 圖片）
    //
    // 之前只有 Reel 一條路 → 移除影片後的草稿會在核准階段就報
    // 「Facebook 貼文需要媒體」，發布階段也會失敗。
    if (media.video) {
      const r = await publishFacebookReel({
        pageId: accountId,
        pageToken: token,
        filePath: job.media_path,
        fileUrl: media.video,
        caption,
      });
      return r;
    }

    const r = await publishFacebookFeed({
      pageId: accountId,
      pageToken: token,
      caption,
      imageUrls: media.images,
    });
    return r;
  }

  if (job.platform === 'instagram') {
    // ⚠️ 2026-12-26：Instagram 現在有兩條路
    //
    //   有影片 → Reel（/media + media_type=REELS）
    //   沒影片 → 圖文貼文（單張圖片或輪播）
    //
    // 甘田的 IG 內容是產品圖文 → 圖文路徑才是主要用途。
    if (media.video) {
      const r = await publishInstagramReel({
        igUserId: accountId,
        token,
        videoUrl: media.video,
        caption,
      });
      return r;
    }

    const r = await publishInstagramFeed({
      igUserId: accountId,
      token,
      imageUrls: media.images,
      caption,
    });
    return r;
  }

  // Threads:依媒體來源決定 media_type
  //
  // ⚠️ 2026-12-25 修正：原本硬寫死 'VIDEO'，導致純文字貼文(Threads 的主要型態)
  //    完全發不出去 —— 因為 TEXT 不需要 media_url，會在前面的媒體檢查被擋下。
  //    判斷順序：有 video_url → VIDEO；有 image_url → IMAGE；否則 → TEXT。
  //
  // ⭐ 2026-12-26 修正：媒體型別**不能靠副檔名**判斷。
  //
  //    實測事故（#3031，2026-12-26）：
  //      media_urls = ['/api/social/media/10', '/api/social/media/9', '/threads/qr_shopee.png']
  //      → `/\.(jpe?g|png|webp|gif)(\?|$)/` 對前兩筆**不成立**（沒有副檔名！）
  //      → allImages=false → 不走輪播；hasImage=false → 不走 IMAGE
  //      → 掉到 TEXT 分支 → **3 張圖全部消失，貼文變成純文字**
  //
  //    → 改成用「media_urls 有幾張」判斷（單一事實來源），不看副檔名。
  //      影片的判定才需要副檔名（媒體 route 只出圖片，所以 media_urls 一定是圖）。
  //
  // ⭐ 2026-12-28：mediaUrls 改用 job-media.ts 的解析結果
  //    （**包含 qr_code_url** → 產品篇的賣場 QR 真的會發出去）。

  // ── 串文：要回覆哪一則 ──
  //
  // ⚠️ 2026-12-25：官方確認 Threads API 有 reply_to_id 參數 → 可以程式串文。
  //    若這筆 job 指定了 reply_to_job_id，去查主貼已發布的 media id，
  //    當作 reply_to_id 帶進去。主貼還沒發布 → 不帶（發成獨立貼文）。
  let replyToId: string | undefined;
  if (job.reply_to_job_id) {
    const parent = await getJob(job.reply_to_job_id);
    if (parent?.content_id) {
      replyToId = parent.content_id;
    }
  }

  const mediaUrls = media.images;

  // ⭐ 多圖輪播（CAROUSEL）：圖片有 2 張以上
  //
  //    官方規格：每張圖建一個子容器（is_carousel_item=true），
  //          再建一個 media_type=CAROUSEL 的容器把 children 串起來。
  //    限制：2–20 張，輪播算 1 則貼文。
  //
  // ⚠️ 不再檢查副檔名 —— 素材 URL 沒有副檔名也是合法的圖片。
  if (mediaUrls.length >= 2) {
    return await publishThreadsCarousel({
      threadsUserId: accountId,
      token,
      imageUrls: mediaUrls,
      text: caption,
      // 🔴 2026-12-28：輪播也要帶 reply_to_id
      //    （舊碼漏了 → 多圖主貼的回覆會發成獨立貼文，不是回覆）
      replyToId,
    });
  }

  if (media.video) {
    return await publishThreadsPost({
      threadsUserId: accountId,
      token,
      videoUrl: media.video,
      mediaType: 'VIDEO',
      text: caption,
      replyToId,
    });
  }

  // 圖文：media.images 優先（單一事實來源，含 QR）
  const imageUrl = mediaUrls[0] ?? undefined;
  if (imageUrl) {
    return await publishThreadsPost({
      threadsUserId: accountId,
      token,
      imageUrl,
      mediaType: 'IMAGE',
      text: caption,
      replyToId,
    });
  }

  // 純文字貼文
  return await publishThreadsPost({
    threadsUserId: accountId,
    token,
    mediaType: 'TEXT',
    text: caption,
    replyToId,
  });
}

// ─────────────────────────────────────────────────────────────
// ⭐ 2026-12-27：立刻回覆（主貼發布後馬上自回一則）
// ─────────────────────────────────────────────────────────────

/**
 * 主貼發布成功後，**立刻**接著發「馬上那則回覆」。
 *
 * 為什麼要有這個函式
 * ------------------
 * Isaac：「在發文後同時馬上貼第一個回覆」
 *
 * 靠 cron 輪詢不可能「馬上」：dispatcher 是 cron 每 15 分鐘跑一次，
 * 主貼發布後回覆要等**下一輪** → 實際延遲 15～30 分鐘。
 *
 * → 所以這裡在**同一個 process 裡**，主貼 publish 回傳後直接接著送回覆。
 *    這才是真正的「馬上」（秒級，不是分鐘級）。
 *
 * ⚠️ 只取 afterSeconds = 0 的那一則；15 分鐘那則走正常排程（claimDue）。
 *
 * ⚠️ 安全閘門：只取 status='approved' 的 → 仍然要人工核准過才會發。
 *
 * ⚠️ 回覆失敗**不影響主貼**（主貼已經發出去了）→ 只記錄成 needs_review。
 */
async function publishImmediateReplies(
  parentJobId: number,
  platform: SocialPlatform,
  accountId: string,
  token: string,
  summary: DispatchSummary
): Promise<void> {
  let replies: PublishJob[];
  try {
    replies = await claimImmediateReplies(parentJobId);
  } catch (e) {
    console.error(
      `[social/dispatch] 取立刻回覆失敗（主貼 ${parentJobId}）: ${toErrorString(e)}`
    );
    return;
  }
  if (replies.length === 0) return;

  for (const reply of replies) {
    summary.claimed += 1;
    try {
      const outcome = await callPublisher(reply, accountId, token);

      if (outcome.ok) {
        await markPublished(reply.id, outcome.contentId, outcome.permalink);
        summary.published += 1;
        summary.results.push({
          id: reply.id,
          platform: reply.platform,
          ok: true,
          contentId: outcome.contentId,
          error: null,
        });
        continue;
      }

      const message = scrubToken(
        outcome.error || '回覆發布失敗（未提供原因）',
        token
      );
      await markFailed(reply.id, message, !!outcome.retryable);
      summary.failed += 1;
      if (!outcome.retryable) summary.needsReview += 1;
      summary.results.push({
        id: reply.id,
        platform: reply.platform,
        ok: false,
        contentId: null,
        error: message,
      });
    } catch (e) {
      const message = scrubToken(
        toErrorString(e),
        resolveToken(reply.platform)
      );
      try {
        await markFailed(reply.id, message, false);
      } catch (inner) {
        console.error(
          `[social/dispatch] 記錄回覆 job ${reply.id} 失敗狀態時又出錯: ${toErrorString(inner)}`
        );
      }
      summary.failed += 1;
      summary.needsReview += 1;
      summary.results.push({
        id: reply.id,
        platform: reply.platform,
        ok: false,
        contentId: null,
        error: message,
      });
    }
  }

  // ⚠️ 參數 platform 目前只在簽名裡保留（未使用 → TS 允許，但要留著說明意圖）
  void platform;
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

/**
 * 執行一次發布批次。
 *
 * 每一筆 job 都包在 try/catch 裡 —— 單筆失敗(連例外)都不能讓整批中止,
 * 否則一筆壞掉的素材會擋住後面所有排程中的內容。
 */
export async function dispatchPublishes(
  opts?: DispatchOptions
): Promise<DispatchSummary> {
  const summary: DispatchSummary = {
    claimed: 0,
    published: 0,
    failed: 0,
    needsReview: 0,
    results: [],
  };

  await ensurePublishTable();

  const limit = Math.min(
    Math.max(Number(opts?.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1),
    MAX_LIMIT
  );
  const platformFilter =
    opts?.platforms && opts.platforms.length > 0
      ? new Set<SocialPlatform>(opts.platforms)
      : null;

  // 只會拿到 approved 的 job(draft 絕不會被取到)
  // 平台過濾在 SQL 層完成,不會誤鎖其他平台的 job。
  const claimed = await claimDue(
    limit,
    platformFilter ? [...platformFilter] : undefined,
    opts?.targetPrefix,
    opts?.onlyIds
  );

  for (const job of claimed) {
    // 保險:平台篩選已在 SQL 層完成,正常情況下不會進入這個分支。
    // 若不符則放回佇列,不影響其他 job。
    if (platformFilter && !platformFilter.has(job.platform)) {
      try {
        await releaseClaim(job.id);
      } catch (e) {
        console.error(
          `[social/dispatch] 放回 job ${job.id} 失敗: ${toErrorString(e)}`
        );
      }
      continue;
    }

    summary.claimed += 1;

    try {
      // ── 1. 目標帳號 id ──
      //
      // ⭐ 2026-12-26：改用 target-account.ts 的單一事實來源。
      //    規則不變（job 欄位優先 → 環境變數 fallback），但：
      //    1. 判定邏輯只有一份 → 不會兩邊不一致
      //    2. 失敗訊息會說明「缺什麼、從哪來」→ 看 last_error 就知道原因
      //
      //    ⚠️ 順序：**先算 target 再算 token** —— 因為 DB 憑證是按
      //    (platform, account_id) 存的，需要知道目標帳號才查得到對應的 token。
      const target = resolveTargetAccount(
        job.platform,
        job.target_account_id
      );
      const accountId = target.targetId;

      if (!target.usable) {
        // 不可用 = 缺 target id 或 target 是佔位字串 → needs_review
        await setNeedsReview(job.id, target.reason);
        summary.needsReview += 1;
        summary.results.push({
          id: job.id,
          platform: job.platform,
          ok: false,
          contentId: null,
          error: target.reason,
        });
        continue;
      }

      // ── 2. token ──
      //
      // ⭐ 2026-12-26：改成 async 版本 → DB 憑證優先，環境變數 fallback。
      //    DB 裡的是「最近一次授權」的結果（OAuth callback 寫入）。
      const token = await resolveTokenAsync(
        job.platform,
        opts?.tokens,
        accountId
      );
      if (!token) {
        const detail = `缺少 token（${job.platform}）—— DB 憑證沒有、環境變數也沒設定`;
        await setNeedsReview(job.id, detail);
        summary.needsReview += 1;
        summary.results.push({
          id: job.id,
          platform: job.platform,
          ok: false,
          contentId: null,
          error: detail,
        });
        continue;
      }

      // ── 3. 媒體來源 ──
      //
      // 🔴 2026-12-28：IG/FB 的**自回覆**不需要媒體（要的是主貼的 content_id）
      //
      //   實測事故：#4730（IG 主貼）的兩則自回覆被這裡擋掉 →
      //     「缺少公開媒體 URL」→ needs_review → 平台上 0 則自回覆。
      //
      //   為什麼會被擋：自回覆是**純文字**（沒有媒體），
      //   而這段檢查在 `callPublisher()` 之前 → 根本走不到留言路徑。
      //
      //   → 回覆跳過這個檢查（交給 callPublisher 的留言分支處理）。
      const isReply = !!job.reply_to_job_id;

      if (job.platform === 'instagram' && !isReply) {
        // IG 一定要公開 URL(Meta 端自己去抓)
        // ⚠️ 2026-12-26：媒體要看 media_urls（單一事實來源），不能只看 media_url
        const hasIgMedia =
          !!job.media_url ||
          (Array.isArray(job.media_urls) && job.media_urls.length > 0);
        if (!hasIgMedia) {
          const detail = '缺少公開媒體 URL';
          await setNeedsReview(job.id, detail);
          summary.needsReview += 1;
          summary.results.push({
            id: job.id,
            platform: job.platform,
            ok: false,
            contentId: null,
            error: detail,
          });
          continue;
        }
      } else if (job.platform === 'threads') {
        // ⚠️ 2026-12-25 修正：Threads 純文字貼文(TEXT)不需要媒體。
        //    原本這裡要求 media_url 必填，導致純文字貼文永遠被擋在 needs_review。
        //    現在只有 caption 也空白的才擋。
        // ⚠️ 2026-12-26：media_urls（多圖輪播）也要算媒體
        const hasMedia =
          !!job.media_url ||
          (Array.isArray(job.media_urls) && job.media_urls.length > 0);
        // ⚠️ 2026-12-29 修正：**必須先剝掉排程 marker 再判斷有沒有文字。**
        //   原本寫 `!!(job.caption ?? '').trim()` → 對 caption = '[TH] ' 回傳 true
        //   → 「文字已被清空、只剩 marker」的草稿會被當成有文字而發出去（空白貼文）。
        const hasText = !!stripDraftMarker(job.caption ?? '').trim();
        if (!hasMedia && !hasText) {
          const detail = '缺少內容（caption 與媒體皆為空）';
          await setNeedsReview(job.id, detail);
          summary.needsReview += 1;
          summary.results.push({
            id: job.id,
            platform: job.platform,
            ok: false,
            contentId: null,
            error: detail,
          });
          continue;
        }
      } else if (
        !job.media_path &&
        !job.media_url &&
        !(Array.isArray(job.media_urls) && job.media_urls.length > 0)
      ) {
        // Facebook 有三種形态：
        //   有影片 → Reel（/video_reels）
        //   有圖   → 圖文貼文（/feed + attached_media）
        //   純文字 → 圖文貼文（/feed 只有 message）← **合法**
        //
        // ⚠️ 2026-12-26：原本這裡一律擋「沒媒體」，
        //    但 /feed 純文字貼文是合法的 → 會把純文字貼文卡在 needs_review。
        //    改成：有 caption 就放行（走圖文路徑）。
        //
        // ⚠️ 但「有影片卻壞掉」要擋：影片網址在但檔案不見了 → 發布會失敗。
        const hasVideo =
          /\.(mp4|mov|m4v|webm)(\?|$)/i.test(job.media_url ?? '') ||
          /\.(mp4|mov|m4v|webm)(\?|$)/i.test(job.media_path ?? '');
        const hasCaption = !!(job.caption ?? '').trim();

        if (hasVideo || !hasCaption) {
          const detail = hasVideo
            ? '缺少媒體來源（影片網址在但沒有可用的媒體路徑）'
            : '缺少媒體來源（media_path / media_url / media_urls 皆無，且沒有文字）';
          await setNeedsReview(job.id, detail);
          summary.needsReview += 1;
          summary.results.push({
            id: job.id,
            platform: job.platform,
            ok: false,
            contentId: null,
            error: detail,
          });
          continue;
        }
      }

      // ── 4. 影片規格(有本地檔才檢查)──
      const specIssue = await checkVideoSpec(job);
      if (specIssue) {
        // 素材問題 → 不可重試,重跑也不會變好
        await setNeedsReview(job.id, specIssue);
        summary.needsReview += 1;
        summary.results.push({
          id: job.id,
          platform: job.platform,
          ok: false,
          contentId: null,
          error: specIssue,
        });
        continue;
      }

      // ── 4.5 ⭐ 2026-12-26：發布前確認是否已貼過 ──
      //
      // Isaac：「在貼文及回應前先確認是否已貼過」
      //
      // createDraft() 的簽章比對只能擋「同一系統建立的重複」。
      // 這一層直接抓帳號最近的貼文來比對 → 擋住「平台上已有但 DB 沒紀錄」的情況
      // （人工在後台發的、别的機器建立的、DB 被清掉的）。
      //
      // ⚠️ 抓不到近期貼文 → 不擋（寧可漏擋也不要卡住正常發布）。
      const recentPosts = await fetchRecentPosts(
        job.platform as 'threads' | 'facebook' | 'instagram',
        accountId as string,
        token
      );
      if (recentPosts && recentPosts.length > 0) {
        const dup = await checkAlreadyPublished(
          job.caption ?? '',
          Array.isArray(job.media_urls) ? job.media_urls : null,
          job.media_url ?? null,
          async () => recentPosts
        );
        if (dup.duplicate) {
          const detail = `跳過：此內容在該帳號已發布過（避免重複貼文傷害帳號權重）`;
          await setNeedsReview(job.id, detail);
          summary.needsReview += 1;
          summary.results.push({
            id: job.id,
            platform: job.platform,
            ok: false,
            contentId: null,
            error: detail,
          });
          continue;
        }
      }

      // ── 5. 發布 ──
      // accountId 在上面已確認 target.usable === true → 一定有值
      const outcome = await callPublisher(job, accountId as string, token);

      if (outcome.ok) {
        // ── ⭐ 2026-12-26：發布後驗證（Isaac 指示）──
        //
        // 「貼文傳送之後必須檢查送的東西是不是都有在」
        //
        // 為什麼需要：#3031 帶 3 張圖，實際發出去的 media_type 卻是 TEXT_POST
        // → 圖片全部消失，但 API 回 200、dispatcher 回 ok。
        //   「發布成功」不等於「東西有送到」。
        //
        // → 驗證不過 → 轉 needs_review（不可重試），
        //   並把原因寫進 last_error → Isaac 在審核台看得到。
        if (job.platform === 'threads' && outcome.contentId) {
          // ⭐ 2026-01-02：預期媒體型別要跟 dispatcher 的實際路由一致
          //   → 影片用 DB 判定過的網址（素材網址沒有副檔名，只看副檔名會誤判成 IMAGE）
          const media = await resolveJobMedia(job);
          const expected = expectedMediaForJob(job, media.video);
          const check = await verifyPublishedPost({
            threadsUserId: accountId as string,
            token,
            contentId: outcome.contentId,
            expectedMediaCount: expected.count,
            expectedMediaType: expected.type,
            expectedTextPrefix: stripDraftMarker(job.caption ?? ''),
          });

          if (!check.ok) {
            const detail = `發布後驗證失敗：${check.problems.join('；')}（預期 ${expected.type} ${expected.count} 張，實際 ${check.actualMediaType ?? '?'} ${check.actualMediaCount} 張）`;
            await setNeedsReview(job.id, detail);
            summary.needsReview += 1;
            summary.results.push({
              id: job.id,
              platform: job.platform,
              ok: false,
              contentId: outcome.contentId,
              error: detail,
            });
            continue;
          }

          // 驗證通過 → 用驗證回來的 permalink（比 API 剛回傳的更可靠）
          const permalink = check.permalink ?? outcome.permalink;
          await markPublished(job.id, outcome.contentId, permalink);
          summary.published += 1;
          summary.results.push({
            id: job.id,
            platform: job.platform,
            ok: true,
            contentId: outcome.contentId,
            error: null,
          });
          // ⭐ 2026-12-27：主貼發布成功 → 立刻接著發「馬上那則回覆」
          await publishImmediateReplies(job.id, job.platform, accountId as string, token, summary);
          continue;
        }

        await markPublished(job.id, outcome.contentId, outcome.permalink);
        summary.published += 1;
        summary.results.push({
          id: job.id,
          platform: job.platform,
          ok: true,
          contentId: outcome.contentId,
          error: null,
        });
        // ⭐ 2026-12-27：主貼發布成功 → 立刻接著發「馬上那則回覆」（FB/IG 走這條）
        await publishImmediateReplies(job.id, job.platform, accountId as string, token, summary);
        continue;
      }

      // ── 6. 失敗 ──
      const message = scrubToken(
        outcome.error || '發布失敗（未提供原因）',
        token
      );
      await markFailed(job.id, message, !!outcome.retryable);
      summary.failed += 1;
      if (!outcome.retryable) summary.needsReview += 1;
      summary.results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        contentId: null,
        error: message,
      });
    } catch (e) {
      // 單筆例外不讓整批中止。publisher 模組契約上不會丟例外,
      // 真丟出來代表未預期的問題 → 不可重試,交人工看。
      const message = scrubToken(toErrorString(e), resolveToken(job.platform, opts?.tokens));
      try {
        await markFailed(job.id, message, false);
      } catch (inner) {
        console.error(
          `[social/dispatch] 記錄 job ${job.id} 失敗狀態時又出錯: ${toErrorString(inner)}`
        );
      }
      summary.failed += 1;
      summary.needsReview += 1;
      summary.results.push({
        id: job.id,
        platform: job.platform,
        ok: false,
        contentId: null,
        error: message,
      });
    }
  }

  return summary;
}
