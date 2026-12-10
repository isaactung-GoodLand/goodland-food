/**
 * 社群客服收件箱 — 送出端（回覆貼文留言 / 回覆 Messenger 私訊）
 *
 * ⚠️ 這裡是整個系統唯一會「對客人說話」的地方。
 *
 *    只有 status='approved' 的訊息會被送出 ——
 *    也就是說每一則回覆都經過人工（approveReply）才會出去。
 *    這是 Meta 開發商政策第 2 條的要求：
 *    預先填入的訊息內容不得自動送出。
 *
 * Graph API 端點
 * --------------
 * - 回覆貼文留言：POST /{comment_id}          body { message }
 *   （需要 pages_manage_engagement；缺 scope 會回 code=200）
 * - 回覆 Messenger：POST /{page_id}/messages   body { recipient:{id:psid}, message:{text} }
 *   （pages_messaging；受 24 小時窗口限制，超時回 code=10）
 *
 * 錯誤處理
 * --------
 * - 錯誤字串一律過 scrubToken —— Graph API 的錯誤偶爾會把 access_token 帶出來，
 *   這些字串會寫進 DB 的 last_error，所以一定要洗乾淨。
 * - 可重試與否用 isRetryableError 判斷（限流 / transient 才值得重試）。
 */

import {
  describeError,
  graphFetch,
  isRetryableError,
  scrubToken,
} from '@/lib/social/graph';
import { pool } from '@/lib/db';
import {
  ensureInboxTable,
  markFailed,
  markReplied,
  resolvePageId,
  resolveToken,
  type InboxKind,
} from '@/lib/social/inbox';

export interface SendReplyInput {
  kind: InboxKind;
  /** post_comment: 貼文 id；messenger_dm: 對話 id */
  threadId: string;
  /** 留言 id 或 PSID */
  sourceId: string;
  reply: string;
  token?: string;
  /** Messenger 送出時要用的 Page ID（未給則從 env 讀） */
  pageId?: string;
}

export interface SendReplyResult {
  ok: boolean;
  error: string | null;
}

/**
 * 實際送出一則回覆。
 *
 * 永不丟例外 —— 失敗回 { ok:false, error }。
 */
export async function sendReply(
  input: SendReplyInput
): Promise<SendReplyResult> {
  const token = resolveToken({ token: input.token });
  if (!token) {
    return {
      ok: false,
      error:
        '[auth] 缺少 Facebook Page access token：請設定 FB_PAGE_ACCESS_TOKEN 或 META_PAGE_TOKEN',
    };
  }

  const reply = (input.reply ?? '').trim();
  if (!reply) {
    return { ok: false, error: '[invalid_request] 回覆內容為空' };
  }

  try {
    if (input.kind === 'post_comment') {
      // 回覆貼文留言 → 直接對留言 id POST
      await graphFetch(`/${input.sourceId}`, token, {
        body: { message: reply },
      });
      return { ok: true, error: null };
    }

    // Messenger 私訊 → 對 page 的 messages 端點 POST
    const pageId = resolvePageId({ pageId: input.pageId });
    if (!pageId) {
      return {
        ok: false,
        error:
          '[invalid_request] 缺少 Facebook Page ID：請設定 FB_PAGE_ID 或 META_PAGE_ID',
      };
    }
    await graphFetch(`/${pageId}/messages`, token, {
      // graph.ts 的 body 型別只允許扁平值，但 Graph API 的 messages 端點
      // 需要巢狀的 recipient/message 物件 → 在此處轉型。
      body: {
        recipient: { id: input.sourceId },
        message: { text: reply },
      } as unknown as Record<string, string | number | boolean | undefined | null>,
    });
    return { ok: true, error: null };
  } catch (e) {
    return {
      ok: false,
      error: scrubToken(describeError(e), token),
    };
  }
}

/**
 * 送出所有「已核准」的回覆。
 *
 * ⚠️ 核心安全性質：**只撈 status='approved'**。
 *    'drafted'（草稿）等未核准的訊息絕對不會被送出。
 *
 * 失敗 → markFailed（記錄錯誤），不丟例外。
 */
export async function dispatchApprovedReplies(opts?: {
  token?: string;
  pageId?: string;
  limit?: number;
}): Promise<{ sent: number; failed: number }> {
  await ensureInboxTable();

  const token = resolveToken({ token: opts?.token });
  const capped = Math.min(Math.max(Number(opts?.limit ?? 20) || 20, 1), 100);

  const { rows } = await pool.query(
    `SELECT id, kind, thread_id, source_id, reply_target, draft_reply
       FROM social_inbox_messages
      WHERE status = 'approved'
      ORDER BY updated_at ASC
      LIMIT $1`,
    [capped]
  );

  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    const reply = (row.draft_reply ?? '').trim();
    const result = await sendReply({
      kind: row.kind as InboxKind,
      threadId: String(row.thread_id),
      // reply_target 才是回覆時該用的 id（留言 id 或 PSID）
      sourceId: String(row.reply_target ?? row.source_id),
      reply,
      token,
      pageId: opts?.pageId,
    });

    if (result.ok) {
      await markReplied(Number(row.id), reply);
      sent++;
    } else {
      await markFailed(Number(row.id), result.error ?? 'unknown error');
      failed++;
    }
  }

  return { sent, failed };
}

/** 供 route 使用：把某筆已核准訊息實際送出，成功/失敗都寫回 DB。 */
export async function dispatchOne(
  id: number,
  reply: string,
  opts?: { token?: string; pageId?: string }
): Promise<SendReplyResult> {
  const { rows } = await pool.query(
    `SELECT id, kind, thread_id, source_id, reply_target
       FROM social_inbox_messages WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) {
    return { ok: false, error: `[not_found] 收件箱訊息 ${id} 不存在` };
  }
  const row = rows[0];
  const result = await sendReply({
    kind: row.kind as InboxKind,
    threadId: String(row.thread_id),
    sourceId: String(row.reply_target ?? row.source_id),
    reply,
    token: opts?.token,
    pageId: opts?.pageId,
  });
  if (result.ok) {
    await markReplied(id, reply);
  } else {
    await markFailed(id, result.error ?? 'unknown error');
  }
  return result;
}

/** 失敗是否值得重試（給呼叫端決定要不要提示人工）。 */
export function isRetryable(error: string | null): boolean {
  if (!error) return false;
  return /\[(rate_limit|transient)\//.test(error);
}

export { isRetryableError };
