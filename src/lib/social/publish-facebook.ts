/**
 * Facebook Reel 發布模組
 *
 * 三段式流程（官方 Reels Publishing API, Graph API v27.0）
 * -------------------------------------------------------
 * 1. start  : POST /{PAGE_ID}/video_reels  body {upload_phase:'start'} → 回 video_id + upload_url
 * 2. upload : POST {upload_url}/{version}/{video_id}
 *             header Authorization: OAuth {token}、file_size（或 file_url）
 *             body 為影片二進位內容
 * 3. finish : POST /{PAGE_ID}/video_reels
 *             query video_id、upload_phase=finish、video_state、description、title…
 *
 * 權限需求：pages_show_list / pages_read_engagement / pages_manage_posts
 * 限流：每 24 小時最多 30 則 API 發布貼文（超過會回 code=4 / subcode=2203971）
 *
 * 設計原則
 * --------
 * - 這支模組「永遠回傳 PublishResult」，不丟例外。發布失敗要寫進 outbox 的
 *   failed 欄位而不是讓排程 worker 整個爆掉（比照 messaging/service.ts 的 outbox 模式）。
 * - 可重試與否一律交給 graph.ts 的 GraphError.kind 判斷：
 *   限流 / transient 才重試；權限不足 / token 失效重試只是白費 API 額度。
 * - 所有錯誤字串都過 scrubToken，避免 page token 寫進 log 或 DB。
 */

import fs from 'node:fs/promises';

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
import { PLATFORM_LIMITS, type VideoProbe } from '@/lib/social/video-spec';

// ─────────────────────────────────────────────────────────────
// 常數
// ─────────────────────────────────────────────────────────────

/**
 * Facebook 貼文說明文字上限。
 *
 * 行為選擇：超過上限「截斷」而不是「報錯」。
 * 理由 —— 截斷可以讓排程流程繼續走（人一眼看就知道內容被截短），
 * 而報錯會讓整支影片白白排程失敗、要人重跑一次。
 * 截斷後補上省略號，讓人一眼看得出有被動過。
 */
export const MAX_CAPTION_LENGTH = 2200;

/** 單一階段最多嘗試次數（含第一次），只針對 retryable 錯誤重試 */
const MAX_ATTEMPTS = 3;

/** 重試退避基準毫秒（指數成長） */
const RETRY_BASE_DELAY_MS = 200;

// ─────────────────────────────────────────────────────────────
// 型別
// ─────────────────────────────────────────────────────────────

export interface FacebookPublishInput {
  pageId: string;
  pageToken: string;
  /** 本地檔案路徑（優先）或公開 URL */
  filePath?: string | null;
  fileUrl?: string | null;
  /** Reel 說明文字 */
  caption: string;
  /** 選填：封面 */
  title?: string | null;
  /** 選填：排程發布時間（秒級 unix timestamp） */
  scheduledPublishTime?: number | null;
  /** 選填：是否 AI 生成 */
  isAiGenerated?: boolean;
}

export interface PublishResult {
  ok: boolean;
  /** 平台上的內容 id（成功時） */
  contentId: string | null;
  /** permalink（若平台回傳） */
  permalink: string | null;
  /** 失敗時的描述 */
  error: string | null;
  /** 是否值得重試 */
  retryable: boolean;
  /** 各階段細節（除錯用） */
  stages: { step: string; ok: boolean; detail?: string }[];
  /** 失敗分類（來自 GraphError.kind，成功時為 null） */
  kind?: FailureKind | null;
}

// ─────────────────────────────────────────────────────────────
// 內部工具
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 說明文字截斷（超過 2200 字元時截到 2199 + 省略號） */
export function truncateCaption(caption: string): string {
  const text = caption ?? '';
  if (text.length <= MAX_CAPTION_LENGTH) return text;
  return text.slice(0, MAX_CAPTION_LENGTH - 1) + '…';
}

/**
 * 重試包裝：只有 retryable 錯誤（限流 / transient）才會再試。
 * 權限不足、token 失效這類錯誤重試只是浪費 API 額度。
 */
async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  label: string
): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      lastErr = e;
      if (!isRetryableError(e)) throw e;
      if (attempt === MAX_ATTEMPTS - 1) break;
      // 指數退避（不帶 jitter，測試要可預測）
      await sleep(RETRY_BASE_DELAY_MS * Math.pow(2, attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label} 失敗`);
}

/** 把 upload 階段的回應轉成 GraphError（upload 不走 graphFetch，所以要自己組） */
function uploadError(res: Response, raw: string, token: string): GraphError {
  let code = 0;
  let subcode: number | null = null;
  let message = `HTTP ${res.status}`;
  let fbtrace: string | null = null;
  try {
    const j = JSON.parse(raw);
    if (j?.error) {
      code = Number(j.error.code ?? 0);
      subcode = j.error.error_subcode != null ? Number(j.error.error_subcode) : null;
      message = String(j.error.message ?? message);
      fbtrace = j.error.fbtrace_id ?? null;
    }
  } catch {
    /* 非 JSON 回應，維持 HTTP 狀態訊息 */
  }
  // 沒有 code 時用 HTTP 狀態推測：5xx / 429 視為暫時性問題可重試
  if (code === 0) {
    if (res.status === 429 || res.status >= 500) {
      return new GraphError(
        scrubToken(message, token),
        0,
        null,
        'transient',
        true,
        null
      );
    }
    return new GraphError(
      scrubToken(message, token),
      0,
      null,
      'invalid_request',
      false,
      null
    );
  }
  const kind = classifyError(code, subcode);
  return new GraphError(
    scrubToken(message, token),
    code,
    subcode,
    kind,
    isRetryableKind(kind),
    fbtrace
  );
}

/**
 * 組出上傳網址。
 *
 * 官方上傳端點是 {upload_url}/{version}/{video_id}，
 * 而 start 階段回傳的 upload_url 已經帶了一段 video id
 * （例：https://rupload.facebook.com/video-upload/123456）。
 * 這裡先扣掉重複的 video id 段落再補版號，避免出現 /123456/v27.0/123456。
 */
export function buildUploadUrl(uploadUrl: string, videoId: string): string {
  let base = uploadUrl.replace(/\/+$/, '');
  // 已經帶版號 → 視為完整端點，直接使用
  if (new RegExp(`/${GRAPH_VERSION.replace(/\./g, '\\.')}$`).test(base)) return base;
  if (base.endsWith(`/${videoId}`)) {
    base = base.slice(0, -(`/${videoId}`).length);
  }
  return `${base}/${GRAPH_VERSION}/${videoId}`;
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

/**
 * 發布一支 Facebook Reel。
 *
 * 步驟：start → upload → finish，每一步都會記到 stages。
 * 任何一步失敗都會回 { ok:false, error, retryable }，不會丟例外。
 */
export async function publishFacebookReel(
  input: FacebookPublishInput
): Promise<PublishResult> {
  const { pageId, pageToken } = input;
  const stages: PublishResult['stages'] = [];

  // ── 前置檢查（不呼叫任何 API）──
  // 檔案不存在 / 沒給影片來源 → 明確錯誤，而且不可重試（重跑也不會變好）
  let bytes = 0;
  let fileBuffer: Buffer | null = null;
  const useLocalFile = !!input.filePath;

  if (useLocalFile) {
    try {
      const st = await fs.stat(input.filePath as string);
      if (!st.isFile()) {
        throw new Error('不是檔案');
      }
      bytes = st.size;
      fileBuffer = await fs.readFile(input.filePath as string);
    } catch {
      const detail = `找不到影片檔案：${input.filePath}`;
      stages.push({ step: 'preflight', ok: false, detail });
      return {
        ok: false,
        contentId: null,
        permalink: null,
        error: scrubToken(detail, pageToken),
        retryable: false,
        stages,
        kind: 'not_found',
      };
    }
  } else if (!input.fileUrl) {
    const detail = '未提供影片來源（需要 filePath 或 fileUrl）';
    stages.push({ step: 'preflight', ok: false, detail });
    return {
      ok: false,
      contentId: null,
      permalink: null,
      error: scrubToken(detail, pageToken),
      retryable: false,
      stages,
      kind: 'invalid_request',
    };
  }

  // 說明文字截斷（超過 2200 字元）
  const caption = truncateCaption(input.caption ?? '');
  const captionTruncated = caption.length !== (input.caption ?? '').length;

  // ── 階段 1：start ──
  let videoId: string;
  let uploadUrl: string;
  try {
    const res = await withRetry(
      () =>
        graphFetch<{ video_id?: string; upload_url?: string }>(
          `/${pageId}/video_reels`,
          pageToken,
          {
            body: {
              upload_phase: 'start',
              access_token: pageToken,
            },
            // 重試由 withRetry 統一處理，graphFetch 本身不再重試
            retries: 0,
          }
        ),
      'start'
    );
    videoId = String(res.data?.video_id ?? '');
    uploadUrl = String(res.data?.upload_url ?? '');
    if (!videoId || !uploadUrl) {
      throw new GraphError(
        'start 階段回應缺少 video_id 或 upload_url',
        0,
        null,
        'invalid_request',
        false,
        null
      );
    }
    stages.push({ step: 'start', ok: true, detail: `video_id=${videoId}` });
  } catch (e) {
    const detail = scrubToken(describeError(e), pageToken);
    stages.push({ step: 'start', ok: false, detail });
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

  // ── 階段 2：upload ──
  try {
    const target = buildUploadUrl(uploadUrl, videoId);
    const headers: Record<string, string> = {
      Authorization: `OAuth ${pageToken}`,
    };
    let body: BodyInit | undefined;

    if (useLocalFile && fileBuffer) {
      headers['file_size'] = String(bytes);
      headers['Content-Type'] = 'application/octet-stream';
      body = new Uint8Array(fileBuffer) as unknown as BodyInit;
    } else {
      // 公開託管檔案 → 用 file_url header，不讀本機檔案
      headers['file_url'] = String(input.fileUrl);
      body = undefined;
    }

    await withRetry(async () => {
      const res = await fetch(target, { method: 'POST', headers, body });
      const raw = await res.text().catch(() => '');
      if (!res.ok) {
        throw uploadError(res, raw, pageToken);
      }
      return raw;
    }, 'upload');

    stages.push({
      step: 'upload',
      ok: true,
      detail: useLocalFile ? `bytes=${bytes}` : `file_url=${input.fileUrl}`,
    });
  } catch (e) {
    const detail = scrubToken(describeError(e), pageToken);
    stages.push({ step: 'upload', ok: false, detail });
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

  // ── 階段 3：finish ──
  const videoState = input.scheduledPublishTime ? 'SCHEDULED' : 'PUBLISHED';
  const finishParams: Record<string, string | number | boolean | undefined | null> = {
    video_id: videoId,
    upload_phase: 'finish',
    video_state: videoState,
    description: caption,
  };
  if (input.title) finishParams.title = input.title;
  if (input.scheduledPublishTime) {
    finishParams.scheduled_publish_time = Math.floor(input.scheduledPublishTime);
  }
  if (input.isAiGenerated) finishParams.is_ai_generated = true;

  try {
    const res = await withRetry(
      () =>
        graphFetch<{ id?: string; video_id?: string; permalink_url?: string }>(
          `/${pageId}/video_reels`,
          pageToken,
          {
            // 同時放 body 與 query：Meta 兩種收，但 query 才是官方文件寫法
            body: finishParams as Record<string, string | number | boolean | undefined | null>,
            params: finishParams,
            retries: 0,
          }
        ),
      'finish'
    );
    const contentId = String(res.data?.video_id ?? res.data?.id ?? videoId);
    const permalink =
      res.data?.permalink_url != null ? String(res.data.permalink_url) : null;
    stages.push({
      step: 'finish',
      ok: true,
      detail: `content_id=${contentId} video_state=${videoState}${
        captionTruncated ? ' caption=已截斷' : ''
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
    const detail = scrubToken(describeError(e), pageToken);
    stages.push({ step: 'finish', ok: false, detail });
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
}

// ─────────────────────────────────────────────────────────────
// 規格檢查 helper
// ─────────────────────────────────────────────────────────────

/** fatal 問題代碼 → 使用者看得懂的訊息 */
const FATAL_MESSAGES: Record<string, string> = {
  '檔案不存在或無法讀取': '找不到影片檔案，或檔案沒有讀取權限',
  '檔案過大': '影片檔案超過 300MB 上限（Facebook／Instagram Reel 限制）',
  '影片過短': '影片長度短於 3 秒，Facebook Reel 至少要 3 秒',
  '影片過長': `影片長度超過 ${PLATFORM_LIMITS.facebook.maxSeconds} 秒（Facebook Reel 上限）`,
  '解析度過寬': '影片寬度超過 1920 像素上限',
  '解析度過低': '影片解析度低於最低需求 540x960',
  '影格率不符': '影格率需介於 24–60 fps 之間',
  '視訊編碼不符': '視訊編碼需為 H.264 或 H.265',
  '沒有視訊軌道': '檔案裡找不到視訊軌道，可能不是影片檔',
  '音訊編碼不符': '音訊編碼需為 AAC',
  '無法解析影片規格': '無法解析影片規格（ffprobe 執行失敗）',
};

/**
 * 把 probe 的問題轉成使用者看得懂的訊息。
 *
 * ok = 沒有致命問題；issues = 所有問題（致命 + 警告）的友善描述。
 */
export function assertReelSpec(probe: VideoProbe): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  for (const f of probe.fatal ?? []) {
    issues.push(FATAL_MESSAGES[f] ?? f);
  }
  for (const i of probe.issues ?? []) {
    // fatal 已用友善版描述過，issues 裡的重複項目跳過
    if (probe.fatal?.some((f) => i.includes(f))) continue;
    issues.push(i);
  }
  return { ok: (probe.fatal ?? []).length === 0, issues };
}
