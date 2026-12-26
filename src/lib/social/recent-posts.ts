/**
 * 發布前的「是否已貼過」檢查（對帳號實際貼文）
 *
 * ⭐ 2026-12-26 新增（Isaac：「在貼文及回應前先確認是否已貼過」）。
 *
 * 為什麼需要這一層（DB 比對不夠）
 * --------------------------------
 * `createDraft()` 的簽章比對只能擋「同一個系統建立的重複內容」。
 * 但還有別的情況平台上已經有這則內容：
 *   - 別台機器 / 人工在 Meta 後台直接發的
 *   - 之前的 DB 紀錄被清掉（測試環境重建）
 *   - 內容改了字但實質重複（簽章不同，但平台上是同一則）
 *
 * → 所以發布前直接抓帳號最近的貼文來比對。
 *
 * ⚠️ 三平台抓法不同（實測確認）：
 *   - Threads：`GET https://graph.threads.com/v1.0/{user_id}/threads?fields=text,media_type`
 *   - Facebook：`GET https://graph.facebook.com/v27.0/{page_id}/feed?fields=message`
 *   - Instagram：`GET https://graph.facebook.com/v27.0/{ig_id}/media?fields=caption`
 */

import { GRAPH_BASE, THREADS_BASE, graphFetch } from './graph';

/** 抓到的近期貼文（正規化後） */
export interface RecentPost {
  text: string | null;
  mediaUrls: string[] | null;
}

/**
 * 依平台抓取該帳號最近的貼文。
 *
 * ⚠️ 抓不到就回 null → 上層會「不擋」（寧可漏擋也不要卡住正常發布）。
 */
export async function fetchRecentPosts(
  platform: 'threads' | 'facebook' | 'instagram',
  accountId: string,
  token: string,
  limit = 50
): Promise<RecentPost[] | null> {
  try {
    if (platform === 'threads') {
      const res = await graphFetch<{
        data?: Array<{ text?: string; media_type?: string }>;
      }>(`${THREADS_BASE}/${accountId}/threads?fields=text,media_type&limit=${limit}`, token, {
        retries: 1,
      });
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      return list.map((p) => ({
        text: p.text ?? null,
        // ⚠️ Threads 的 media 網址不在 text 欄位 → 媒體簽章比對對 Threads 無效
        //    → 只靠文字比對（夠用：同一則重貼的文字必然相同）
        mediaUrls: null,
      }));
    }

    if (platform === 'facebook') {
      const res = await graphFetch<{
        data?: Array<{ message?: string }>;
      }>(`${GRAPH_BASE}/${accountId}/feed?fields=message&limit=${limit}`, token, {
        retries: 1,
      });
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      return list.map((p) => ({ text: p.message ?? null, mediaUrls: null }));
    }

    if (platform === 'instagram') {
      const res = await graphFetch<{
        data?: Array<{ caption?: string }>;
      }>(`${GRAPH_BASE}/${accountId}/media?fields=caption&limit=${limit}`, token, {
        retries: 1,
      });
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      return list.map((p) => ({ text: p.caption ?? null, mediaUrls: null }));
    }

    return null;
  } catch {
    // 抓不到 → 回 null（不擋）
    return null;
  }
}
