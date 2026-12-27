/**
 * Threads 發布模組
 *
 * 官方流程（2026-12-10 查證 developers.facebook.com）
 * ------------------------------------------------------------
 *  1. 建立容器  POST https://graph.threads.com/v1.0/{THREADS_USER_ID}/threads
 *                body: { media_type, text | video_url | image_url }
 *  2. 等約 30 秒（官方建議，等容器把媒體處理完）
 *  3. 發布      POST https://graph.threads.com/v1.0/{THREADS_USER_ID}/threads_publish
 *                body: { creation_id: "<container_id>" } → Threads Media ID
 *
 * 注意 Threads 是獨立 host
 * ----------------------
 *  Threads API v1.0 固定版本，**不跟 Graph API v27.0 走**，
 *  必須打 graph.threads.com。graphFetch 收到 http 開頭的 path
 *  會改走絕對網址並自動附上 access_token，所以這裡直接傳絕對 URL。
 *
 * media_type 合法值
 * -----------------
 *  只有 TEXT | IMAGE | VIDEO | CAROUSEL。本模組處理前三者
 *  （CAROUSEL 需要多個 media id，流程與規格都不同，另行實作）。
 *
 * 權限需求
 * --------
 *  threads_basic（必選）、threads_content_publish。
 *
 * 限制
 * ----
 *  - TEXT 文案上限 500 **字元**（官方說明以 UTF-8 bytes 計，
 *    因此 emoji 一個算 4 bytes → 這裡用 byte length 判定）
 *  - VIDEO 最長 300 秒、≤1GB
 *  - 媒體必須是公開可存取的 URL
 *  - 額度：每 profile 24 小時 250 則
 *
 * 安全
 * ----
 *  token 一律從參數傳入，不寫死、不寫進 log；
 *  錯誤訊息一律經 scrubToken 洗過。
 */

import {
  THREADS_BASE,
  describeError,
  isRetryableError,
  scrubToken,
  graphFetch,
} from '@/lib/social/graph';
// ⭐ 2026-12-26：文字長度計算（實測證實是 code points，不是 bytes）
import { truncateToChars } from '@/lib/social/text-length';

export interface ThreadsPublishInput {
  /** Threads 帳號 id（不是 Page id） */
  threadsUserId: string;
  token: string;
  /** 公開可存取的 https URL（media_type=VIDEO 時必填） */
  videoUrl?: string | null;
  /** media_type: TEXT | IMAGE | VIDEO */
  mediaType: 'TEXT' | 'IMAGE' | 'VIDEO';
  /** TEXT 最多 500 字元 */
  text?: string | null;
  /** IMAGE 用的公開 URL */
  imageUrl?: string | null;
  isAiGenerated?: boolean;
  /**
   * 要回覆的貼文 id（官方參數 reply_to_id）。
   *
   * ⚠️ 2026-12-25：早先以為 Threads API 不支援 reply_to_id（搜尋無果），
   *    經 Gemini CLI 交叉查證官方文件後確認**有這個參數**。
   *    官方文件：developers.facebook.com/docs/threads/posts
   *    → reply_to_id：要被回覆的貼文 id
   *    → reply_control：everyone / accounts_you_follow / mentioned_only /
   *      parent_post_author_only / followers_only（誰能回覆）
   */
  replyToId?: string | null;
  /** reply_control：限制誰能回覆這則（官方值） */
  replyControl?:
    | 'everyone'
    | 'accounts_you_follow'
    | 'mentioned_only'
    | 'parent_post_author_only'
    | 'followers_only'
    | null;
  /** publish 前等待毫秒（相容舊參數；新版改用容器狀態輪詢） */
  waitBeforePublishMs?: number;
  /**
   * 等待容器 ready 的最長毫秒（預設 90 秒）。
   *
   * ⭐ 2026-12-25：官方文件只說「等約 30 秒」，但實務上**固定等待不可靠**：
   *    媒體（圖片/影片）是 Meta 端非同步抓取處理的，處理時間不固定。
   *    固定 30 秒後就 publish，若容器還沒好 →
   *    Meta 回 "The requested resource does not exist"（錯誤訊息完全看不出原因）。
   *
   *    正確做法（社群實作驗證）：輪詢 GET /{creation_id}?fields=status,error_message
   *    直到 status == FINISHED 再 publish。
   *    status 意義：
   *      IN_PROGRESS → 還在處理，publish 會失敗
   *      FINISHED    → 可以 publish ✅
   *      PUBLISHED   → 已發佈
   *      ERROR       → 處理失敗（看 error_message）
   *      EXPIRED     → 過期，要重建容器
   */
  containerReadyTimeoutMs?: number;
  /** 輪詢間隔毫秒（預設 2000） */
  containerPollIntervalMs?: number;
}

export interface PublishResult {
  ok: boolean;
  contentId: string | null;
  permalink: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
}

// ─────────────────────────────────────────────────────────────
// 常數
// ─────────────────────────────────────────────────────────────

/** Threads 文案上限（官方：500 字元） */
export const THREADS_TEXT_LIMIT = 500;

/**
 * 官方建議的 publish 前等待時間（毫秒）。
 *
 * ⚠️ 2026-12-25：**預設改為 0**。
 *    官方說「等約 30 秒」是平均值而非保證，媒體由 Meta 端非同步抓取處理，
 *    時間不固定。現在改成輪詢容器 status 直到 FINISHED（見 containerReadyTimeoutMs），
 *    比固定等待可靠。保留此常數僅為相容舊呼叫端。
 */
export const THREADS_DEFAULT_WAIT_MS = 0;

/** 本模組支援的 media_type */
export const THREADS_MEDIA_TYPES = ['TEXT', 'IMAGE', 'VIDEO'] as const;

// ─────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Threads 的媒體網址必須是公開可存取的 https URL */
export function isPublicHttpsUrl(url: string): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:';
}

/**
 * 截斷文案到 Threads 上限。
 *
 * ⭐ 2026-12-26 修正：**原本用 Buffer.byteLength() 算長度是錯的。**
 *
 *    官方文件說「500 characters」，但同一頁又說「emoji 按 UTF-8 bytes 算」——
 *    照 bytes 實作會讓中文貼文被砍到 166 字（3 倍嚴苛），
 *    而且**發布時會自動截斷** → 內容被腰斬還不會報錯。
 *
 *    實測（scripts/probe-threads-text-limit.ts，只建立容器不發布）：
 *      中文 500 字 ✅ / 501 字 ❌ → 中文 1 字 = 1 字元
 *      😀 × 500 ✅ / × 501 ❌    → 單 code point emoji = 1
 *      🇹🇼 × 250 ✅ / × 251 ❌   → 國旗（2 cp）= 1
 *      👨‍👩‍👧 × 250 ❌（1250 cp）  → ZWJ 序列不合併，算 5
 *      ❤️ × 500 ❌（1000 cp）    → 變色 selector 算 2
 *    錯誤訊息：「Param text must be at most 500 characters long.」
 *
 *    → 規則是 **code points 計數**（Array.from 的長度）。
 *    與 Instagram 的 truncateCaption() 同一套。
 */
export function truncateThreadsText(text: string): { text: string; truncated: boolean } {
  return truncateToChars(text, THREADS_TEXT_LIMIT);
}

function fail(
  stages: { step: string; ok: boolean; detail?: string }[],
  step: string,
  error: string,
  retryable: boolean,
  detail?: string
): PublishResult {
  stages.push({ step, ok: false, detail: detail ?? error });
  return { ok: false, contentId: null, permalink: null, error, retryable, stages };
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

/**
 * 發布一則 Threads貼文。
 *
 * 回傳值不會 throw：所有失敗都包在 PublishResult 裡。
 */
export async function publishThreadsPost(input: ThreadsPublishInput): Promise<PublishResult> {
  const {
    threadsUserId,
    token,
    videoUrl,
    mediaType,
    text,
    imageUrl,
    isAiGenerated,
    replyToId,
    replyControl,
    waitBeforePublishMs = THREADS_DEFAULT_WAIT_MS,
    containerReadyTimeoutMs,
    containerPollIntervalMs,
  } = input;

  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：參數驗證（不呼叫任何 API）──
  if (!(THREADS_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    return fail(
      stages,
      'validate',
      `media_type 非法：${String(mediaType)}（合法值：TEXT / IMAGE / VIDEO）`,
      false,
      `media_type=${String(mediaType)}`
    );
  }

  const body: Record<string, string | number | boolean | undefined | null> = {
    media_type: mediaType,
  };

  if (mediaType === 'TEXT') {
    if (!text) {
      return fail(stages, 'validate', 'media_type=TEXT 時 text 為必填', false, '缺少 text');
    }
    const t = truncateThreadsText(text);
    body.text = t.text;
    stages.push({
      step: 'validate',
      ok: true,
      detail: t.truncated
        ? `text 超過 ${THREADS_TEXT_LIMIT} bytes，已截斷`
        : '參數驗證通過',
    });
  } else if (mediaType === 'VIDEO') {
    if (!videoUrl) {
      return fail(stages, 'validate', 'media_type=VIDEO 時 videoUrl 為必填', false, '缺少 videoUrl');
    }
    if (!isPublicHttpsUrl(videoUrl)) {
      return fail(
        stages,
        'validate',
        '影片網址必須是公開可存取的 https URL（Meta 端需要自行抓取該網址）',
        false,
        `videoUrl 不合法：${scrubToken(String(videoUrl), token)}`
      );
    }
    body.video_url = videoUrl;
    if (text) body.text = truncateThreadsText(text).text;
    stages.push({ step: 'validate', ok: true, detail: '參數驗證通過' });
  } else {
    // IMAGE
    if (!imageUrl) {
      return fail(stages, 'validate', 'media_type=IMAGE 時 imageUrl 為必填', false, '缺少 imageUrl');
    }
    if (!isPublicHttpsUrl(imageUrl)) {
      return fail(
        stages,
        'validate',
        '圖片網址必須是公開可存取的 https URL',
        false,
        `imageUrl 不合法：${scrubToken(String(imageUrl), token)}`
      );
    }
    body.image_url = imageUrl;
    if (text) body.text = truncateThreadsText(text).text;
    stages.push({ step: 'validate', ok: true, detail: '參數驗證通過' });
  }

  if (isAiGenerated != null) body.is_ai_generated = isAiGenerated;

  // reply_to_id / reply_control（官方參數，2026-12-25 經 Gemini CLI 交叉查證確認）
  if (replyToId) body.reply_to_id = replyToId;
  if (replyControl) body.reply_control = replyControl;

  // ── 步驟 1：建立容器 ──
  let containerId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads`,
      token,
      { body, retries: 0 }
    );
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
      err
    );
  }

  // ── 步驟 2：等待容器 ready ──
  //
  // ⭐ 2026-12-25：改成「輪詢容器狀態」而非固定等待。
  //    官方文件說「等約 30 秒」是平均值，不是保證。
  //    媒體由 Meta 端非同步抓取處理，時間不固定；
  //    容器沒 ready 就 publish → Meta 回 "The requested resource does not exist"，
  //    錯誤訊息完全看不出真正原因（極易誤判）。
  const pollIntervalMs = containerPollIntervalMs ?? 2000;
  const readyTimeoutMs = containerReadyTimeoutMs ?? 90_000;

  // 相容舊參數：若明確給了 waitBeforePublishMs 且沒給 timeout，先睡一下
  if (waitBeforePublishMs && waitBeforePublishMs > 0) {
    await sleep(waitBeforePublishMs);
  }

  // 輪詢 GET /{creation_id}?fields=status,error_message
  let containerStatus = 'UNKNOWN';
  let containerErrorMessage: string | undefined;
  const deadline = Date.now() + readyTimeoutMs;
  let ready = false;
  // ⚠️ 2026-12-25：若回應完全沒有 status 欄位（例如權限不足或端點不支援），
  //    不要卡在輪詢裡 —— 退回舊的固定等待行為（不額外等待），維持既有行為相容。
  let statusUnsupported = false;

  while (Date.now() < deadline) {
    try {
      const res = await graphFetch<{
        status?: string;
        error_message?: string;
      }>(`${THREADS_BASE}/${containerId}?fields=status,error_message`, token, {
        retries: 1,
      });
      const rawStatus = res.data?.status;
      if (!rawStatus) {
        // 查不到 status → 無法用輪詢判斷，改走相容路徑
        statusUnsupported = true;
        break;
      }
      containerStatus = String(rawStatus);
      containerErrorMessage = res.data?.error_message;
      if (containerStatus === 'FINISHED' || containerStatus === 'PUBLISHED') {
        ready = true;
        break;
      }
      if (containerStatus === 'ERROR' || containerStatus === 'EXPIRED') {
        break; // 終態，跳出
      }
    } catch {
      // 輪詢期間查不到（容器還沒建立完）是正常現象，繼續等
    }
    await sleep(pollIntervalMs);
  }

  if (statusUnsupported) {
    // 相容路徑：無法取得 status → 直接 publish（沿用舊行為）
    stages.push({
      step: 'wait',
      ok: true,
      detail: '容器 status 不可用，略過輪詢直接發布',
    });
  } else if (!ready) {
    const detail =
      containerStatus === 'ERROR'
        ? `容器處理失敗：${containerErrorMessage ?? '未提供原因'}`
        : containerStatus === 'EXPIRED'
          ? '容器已過期，需重新建立'
          : `等待容器 ready 超時（${readyTimeoutMs}ms，最後狀態=${containerStatus}）`;
    return fail(stages, 'wait', detail, false, detail);
  } else {
    stages.push({
      step: 'wait',
      ok: true,
      detail: `容器狀態=${containerStatus}（輪詢確認 ready）`,
    });
  }

  // ── 步驟 3：發布 ──
  let mediaId: string;
  try {
    const res = await graphFetch<{ id?: string }>(
      `${THREADS_BASE}/${threadsUserId}/threads_publish`,
      token,
      { body: { creation_id: containerId }, retries: 0 }
    );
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
      err
    );
  }

  // ── 步驟 3.5：確認回傳的 media id 確實是「這一次」發布的 ──
  //
  // ⚠️ 2026-12-27 實測事故：
  //   #3969 / #3970（Threads 回覆鏈）貼出去之後，驗證階段拿到的
  //   貼文內容是**別的 job 的文案**（#3032 的「絲襪奶茶沒有絲襪?」+ 4 張圖），
  //   而回覆鏈自己的內容（純文字）完全沒出現。
  //   → publisher 回傳的 media id 指向了別的貼文。
  //
  //   這裡加一道確認：把剛發布的貼文讀回來，看它的 text 開頭
  //   是不是我們這次要送的內容。不是 → 立刻當成不可重試的錯誤，
  //   不要再發一次（重發只會讓帳號上多一則不對的貼文）。
  if (text) {
    const expectPrefix = text.replace(/^\s+/, '').slice(0, 20);
    try {
      const res = await graphFetch<{ text?: string }>(
        `${THREADS_BASE}/${mediaId}?fields=text`,
        token,
        { retries: 0 }
      );
      const actual = String(res.data?.text ?? '').replace(/^\s+/, '');
      // ⚠️ 讀不到 text（空字串）→ 沒有足夠資訊判斷 → 放行，不要擋掉成功的發布。
      //    只有「明確讀到不同的內容」才算失敗。
      if (actual && expectPrefix && !actual.startsWith(expectPrefix)) {
        const detail =
          `發布結果不符預期：media ${mediaId} 的內容開頭是「${actual.slice(0, 24)}」，` +
          `預期「${expectPrefix.slice(0, 24)}」`;
        stages.push({ step: 'verify_identity', ok: false, detail });
        // 不可重試：重發只會多一則不對的貼文
        return fail(stages, 'verify_identity', detail, false, detail);
      }
      stages.push({
        step: 'verify_identity',
        ok: true,
        detail: 'media id 與送出內容一致',
      });
    } catch (e) {
      // 讀不到就放行（不因確認步驟本身失敗而擋掉成功的發布）
      const err = describeError(e);
      stages.push({
        step: 'verify_identity',
        ok: true,
        detail: `無法確認（不阻擋）：${scrubToken(err, token).slice(0, 80)}`,
      });
    }
  }

  // Threads API 未提供穩定的 permalink 欄位 → 回傳 null（不影響成功判定）
  return { ok: true, contentId: mediaId, permalink: null, error: null, retryable: false, stages };
}

// ─────────────────────────────────────────────────────────────
// 刪除
// ─────────────────────────────────────────────────────────────

/**
 * 刪除一則已發布的 Threads 貼文。
 *
 * ⚠️ 2026-12-25 修正（經 Gemini CLI 交叉查證 + 官方文件比對）：
 *    正確端點是 `DELETE /{threads-media-id}` —— **path 只放 media id，不放 threads user id**。
 *    早先版本寫成 `/{threadsUserId}/{mediaId}` 是錯的。
 *
 *    需求權限：threads_basic + **threads_delete**
 *    限制：只能刪自己發的貼文；每 24 小時 100 次刪除配額。
 *
 *    實務上可靠的刪除方式是**手動**：Threads App → 該貼文 → ⋯ → 刪除。
 *    API 失敗時呼叫端要能接受這個結果。
 */
export async function deleteThreadsPost(input: {
  threadsUserId: string;
  token: string;
  /** 已發布的 media id（publishThreadsPost 回傳的 contentId） */
  contentId: string;
}): Promise<{ ok: boolean; error: string | null; retryable: boolean }> {
  const { threadsUserId, token, contentId } = input;

  if (!contentId) {
    return { ok: false, error: '缺少 contentId（media id）', retryable: false };
  }

  try {
    // 官方：DELETE /{threads-media-id}（threadsUserId 保留為參數供呼叫端對照，不進 path）
    const res = await graphFetch(`${THREADS_BASE}/${contentId}`, token, {
      method: 'DELETE',
      retries: 0,
    });
    // Graph DELETE 成功回 { success: true } 或空物件
    const ok = res.data?.success !== false;
    return { ok, error: ok ? null : '刪除被平台拒絕', retryable: false };
  } catch (e) {
    const err = describeError(e);
    return {
      ok: false,
      error: `刪除失敗：${scrubToken(err, token)}（若平台未開放此端點或缺 threads_delete 權限，請手動刪除）`,
      retryable: isRetryableError(e),
    };
  }
}
