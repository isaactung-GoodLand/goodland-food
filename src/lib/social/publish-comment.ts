/**
 * Meta 留言（自回覆）發布 — Facebook 貼文留言 + Instagram 媒體留言
 *
 * ⭐ 2026-12-28 新增。為什麼需要這一支
 * --------------------------------------
 * 自回覆鏈（reply-chain.ts）建立的回覆 job 是**純文字**、沒有媒體。
 * 但 IG/FB 的「發貼文」路徑要求有媒體：
 *   - `publishInstagramFeed()` → 強制 `imageUrls.length > 0` → 純文字直接失敗
 *   - `publishFacebookFeed()`  → 可以純文字，但那會變成**獨立貼文**（垃圾串）
 *
 * → 所以 IG/FB 的自回覆必須走**留言 API**（`/{id}/comments`），
 *   不能靠「把回覆當貼文發」。
 *
 * ⚠️ 2026-12-27 實測教訓（dual dispatcher race）
 *   當回覆被誤發成獨立貼文時，兩支 dispatcher 互相搶 job
 *   → 同一則回覆被重複發出 25 則 → 帳號權重掉。
 *   → 留言 API 能從根本避免這類「看起來像貼文」的垃圾串。
 *
 * 端點（實測確認，2026-12-28）
 * --------------------------------
 *   Instagram: POST /v27.0/{media-id}/comments   body { message }
 *   Facebook:  POST /v27.0/{post-id}/comments    body { message }
 *
 * ⚠️ Instagram **不是** `/{ig-user-id}/media/{media-id}/comments`
 *   （實測回 `Unknown path components` → code 2500）。
 *
 * 權限（2026-12-28 實測 debug_token）
 * -----------------------------------
 *   Instagram: `instagram_manage_comments` ✅ 已授權
 *   Facebook:  `pages_manage_engagement` ✅ 已授權
 *   （兩支 token 都有，expires=0 = 長期有效）
 *
 * 限制
 * ----
 *   - 留言文字上限：Facebook 8000 字元、Instagram 2200 字元
 *     （甘田的規則是 Threads 500 → 三平台取最嚴的 500，這裡用 500）
 *   - Instagram Private Reply / 追蹤者留言限制不適用（這是**自己貼文的留言**）
 *   - 留言不會出現在「貼文時間軸」，但會出現在該則貼文的留言區
 */

import {
  describeError,
  graphFetch,
  isRetryableError,
  scrubToken,
} from '@/lib/social/graph';

/** 留言文字上限（甘田跨平台取最嚴 → 對齊 Threads 的 500 code points） */
export const COMMENT_TEXT_LIMIT = 500;

export type CommentPlatform = 'facebook' | 'instagram';

export interface PublishCommentInput {
  platform: CommentPlatform;
  /** 要留言的物件 id：IG media id / FB post id */
  objectId: string;
  /** access token（Page token / IG token） */
  token: string;
  /** 留言文字 */
  message: string;
}

export interface CommentPublishResult {
  ok: boolean;
  /** Meta 回的留言 id */
  commentId: string | null;
  error: string | null;
  retryable: boolean;
  stages: { step: string; ok: boolean; detail?: string }[];
}

function fail(
  stages: { step: string; ok: boolean; detail?: string }[],
  step: string,
  detail: string,
  retryable: boolean,
  error?: string
): CommentPublishResult {
  stages.push({ step, ok: false, detail: error ?? detail });
  return {
    ok: false,
    commentId: null,
    error: detail,
    retryable,
    stages,
  };
}

/**
 * 截斷留言到上限。
 * 以「字元（code point）」計算 —— 中文 1 字算 1 個。
 */
export function truncateComment(message: string): {
  text: string;
  truncated: boolean;
} {
  const chars = Array.from(message ?? '');
  if (chars.length <= COMMENT_TEXT_LIMIT) {
    return { text: message ?? '', truncated: false };
  }
  return { text: chars.slice(0, COMMENT_TEXT_LIMIT).join(''), truncated: true };
}

/**
 * 發布一則留言。
 *
 * 回傳值不會 throw —— 所有失敗都包在 CommentPublishResult 裡，
 * 由上層（dispatcher）決定要不要重試。
 */
export async function publishComment(
  input: PublishCommentInput
): Promise<CommentPublishResult> {
  const { platform, objectId, token, message } = input;
  const stages: { step: string; ok: boolean; detail?: string }[] = [];

  // ── 步驟 0：參數驗證（不呼叫任何 API）──
  if (!objectId || !objectId.trim()) {
    return fail(stages, 'validate', '缺少留言對象 id（objectId）', false);
  }

  const { text, truncated } = truncateComment(message ?? '');
  if (!text.trim()) {
    return fail(stages, 'validate', '留言內容是空的', false);
  }
  stages.push({
    step: 'validate',
    ok: true,
    detail: truncated
      ? `留言超過 ${COMMENT_TEXT_LIMIT} 字元，已截斷`
      : `留言 ${Array.from(text).length} 字元`,
  });

  // ── 步驟 1：送出留言 ──
  //
  // ⚠️ 端點兩個平台一樣：`/{id}/comments` → 只有路徑前綴不同（都是 v27.0）
  //    IG 用 media id、FB 用 post id。
  try {
    const res = await graphFetch<{ id?: string }>(
      `/${encodeURIComponent(objectId)}/comments`,
      token,
      {
        body: { message: text },
        retries: 1,
      }
    );

    const commentId = String(res.data?.id ?? '');
    if (!commentId) {
      return fail(stages, 'publish', '留言失敗：回應缺少 comment id', false);
    }

    stages.push({ step: 'publish', ok: true, detail: `comment=${commentId}` });
    return {
      ok: true,
      commentId,
      error: null,
      retryable: false,
      stages,
    };
  } catch (e) {
    const err = describeError(e);
    return fail(
      stages,
      'publish',
      `留言失敗：${scrubToken(err, token)}`,
      isRetryableError(e),
      err
    );
  }
}
