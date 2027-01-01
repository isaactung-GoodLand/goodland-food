/**
 * 社群貼文「發布後驗證」— 檢查送出去的東西是不是都在
 *
 * ⭐ 2026-12-26 Isaac 指示：「貼文傳送之後必須檢查送的東西是不是都有在」
 *
 * 為什麼需要
 * ----------
 * 2026-12-26 實測事故：#3031 有 3 張圖（media_urls 3 筆），
 * 但實際發出去的 Threads 貼文 `media_type` 是 **TEXT_POST**（純文字，零圖片）。
 *
 * 根因：dispatcher 用**副檔名**判斷媒體型別：
 *   `/\.(jpe?g|png|webp|gif)(\?|$)/i.test(url)`
 * 但甘田的素材走 `/api/social/media/<id>` —— **沒有副檔名** →
 *   allImages = false → 不走輪播
 *   hasImage = false → 不走 IMAGE
 *   → 掉到最後的 TEXT 分支 → 圖片全部消失。
 *
 * → 本模組提供「**發布後**」的驗證：拉回該則貼文的 media 欄位，
 *   確認媒體型別與數量符合預期。抓不到就回報，不當作成功。
 *
 * 驗證項目
 * --------
 * 1. media_type：預期 IMAGE / CAROUSEL_ALBUM / VIDEO / TEXT_POST
 * 2. media 數量：輪播時要等於預期張數
 * 3. text 開頭：確認貼出去的文案跟草稿一致（避免被截斷成空）
 * 4. permalink：有就記錄，沒有只當提示（Threads 會延遲幾秒才給）
 *
 * 用法
 * ---
 * ```ts
 * const v = await verifyPublishedPost({
 *   threadsUserId, token, contentId, expectedMediaCount, expectedMediaType,
 * });
 * if (!v.ok) → 該筆 job 轉 needs_review，並把原因寫進 last_error
 * ```
 */

import { scrubToken } from '@/lib/social/graph';

const THREADS_BASE = 'https://graph.threads.net/v1.0';

export type ExpectedMediaType =
  | 'IMAGE'
  | 'CAROUSEL_ALBUM'
  | 'VIDEO'
  | 'TEXT_POST';

export interface VerifyInput {
  threadsUserId: string;
  token: string;
  contentId: string;
  /** 預期貼文要帶幾張媒體（0 = 純文字） */
  expectedMediaCount: number;
  /** 預期的 media_type；不給就只檢查數量 */
  expectedMediaType?: ExpectedMediaType;
  /** 預期文案開頭（前 20 字），用來確認貼出去的內容沒被吃掉 */
  expectedTextPrefix?: string;
}

export interface VerifyResult {
  ok: boolean;
  contentId: string;
  permalink: string | null;
  actualMediaType: string | null;
  actualMediaCount: number;
  actualText: string | null;
  problems: string[];
}

/**
 * Threads 回傳的 media 型別 → 媒體數量
 *
 * 🔴 2026-12-28 修正（實測）：`children` **不是陣列**，是 `{ data: [...] }` 物件。
 *    舊碼只認 `Array.isArray(children)` → 對輪播一律算出 1 張
 *    → #3968 實際 2 張卻報「預期 2 張，實際 1 張」→ 成功的貼文被轉 needs_review。
 *
 *    → 兩種形狀都要認（Graph 有時回陣列、有時回 {data:[...]}）。
 */
export function countMedia(obj: Record<string, unknown>): number {
  // 輪播：children 可能是 { data: [...] } 或直接是陣列
  const children = obj.children as unknown;
  if (Array.isArray(children)) return children.length;
  if (children && typeof children === 'object') {
    const inner = (children as Record<string, unknown>).data;
    if (Array.isArray(inner)) return inner.length;
  }

  // 單圖／影片：media_type 本身就是型別 → 1 個媒體
  const mt = obj.media_type as string | undefined;
  if (mt && mt !== 'TEXT' && mt !== 'TEXT_POST') return 1;

  // 巢狀 media 物件
  const media = obj.media as Record<string, unknown> | undefined;
  if (media) {
    const inner = media.image_url ?? media.video_url;
    if (inner) return 1;
  }
  return 0;
}

export async function verifyPublishedPost(
  input: VerifyInput
): Promise<VerifyResult> {
  const {
    threadsUserId,
    token,
    contentId,
    expectedMediaCount,
    expectedMediaType,
    expectedTextPrefix,
  } = input;

  const problems: string[] = [];
  const result: VerifyResult = {
    ok: false,
    contentId,
    permalink: null,
    actualMediaType: null,
    actualMediaCount: 0,
    actualText: null,
    problems,
  };

  // 🔴 2026-12-28 修正（實測）：端點改成 `/{contentId}`，不要用 `/{userId}/threads?ids=`
  //
  //    舊碼用 `?ids={contentId}` → **Threads API 忽略 `ids`** → 回傳該帳號最近 25 則
  //    → `data[0]` 是「最新那篇」，不是被驗的那篇
  //    → 實測：驗 2026-12-28 那篇時 data[0] 剛好是它（看似正常），
  //       驗 2026-12-27 那篇時 data[0] 就變成別篇 → 媒體數量/文案全部對不上。
  //
  //    → 改用單篇端點，指定 id 直接回該則貼文（實測可用）。
  //
  // ⚠️ **不要帶 `media` 欄位**（實測）：單篇端點回
  //    `Tried accessing nonexisting field (media)（code 100）`
  //    → 整個查詢失敗 → 所有貼文都會被判成驗證失敗。
  //    `children` 已經足夠判斷輪播張數；單圖/影片靠 `media_type` 判斷。
  const url =
    `${THREADS_BASE}/${encodeURIComponent(contentId)}` +
    `?fields=id,text,media_type,permalink,children` +
    `&access_token=${encodeURIComponent(token)}`;

  let payload: Record<string, unknown>;
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const text = await res.text();
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      problems.push(`Graph 回應無法解析：${scrubToken(text.slice(0, 160), token)}`);
      return result;
    }
  } catch (e) {
    problems.push(`驗證請求失敗：${scrubToken(String(e), token)}`);
    return result;
  }

  // Graph 層級錯誤
  if (payload.error) {
    const err = payload.error as Record<string, unknown>;
    problems.push(
      `Graph 錯誤：${String(err.message ?? 'unknown')}（code ${String(err.code ?? '?')}）`
    );
    return result;
  }

  // 🔴 單篇端點回的是**物件本身**（不是 { data: [...] }）→ 直接當成 item
  const item = payload as Record<string, unknown>;

  // ⚠️ 單篇端點沒有回 id → 表示查不到（已刪除或權限不足）
  if (!item.id) {
    problems.push('查不到該則貼文（可能已被刪除或 token 權限不足）');
    return result;
  }

  result.permalink = item.permalink ? String(item.permalink) : null;
  result.actualMediaType = item.media_type ? String(item.media_type) : null;
  result.actualText = item.text ? String(item.text) : null;
  result.actualMediaCount = countMedia(item);

  // ── 檢查 1：媒體型別 ──
  if (expectedMediaType && result.actualMediaType !== expectedMediaType) {
    problems.push(
      `media_type 不符：預期 ${expectedMediaType}，實際 ${result.actualMediaType ?? '（無）'}`
    );
  }

  // ── 檢查 2：媒體數量 ──
  if (result.actualMediaCount !== expectedMediaCount) {
    problems.push(
      `媒體數量不符：預期 ${expectedMediaCount} 張，實際 ${result.actualMediaCount} 張`
    );
  }

  // ── 檢查 3：文案有沒有被吃掉 ──
  if (expectedTextPrefix) {
    const actual = (result.actualText ?? '').replace(/^\s+/, '');
    const prefix = expectedTextPrefix.replace(/^\s+/, '');
    if (!actual.startsWith(prefix.slice(0, 20))) {
      problems.push(
        `文案不符：貼出去開頭是「${actual.slice(0, 24)}」，預期「${prefix.slice(0, 24)}」`
      );
    }
  }

  // ── 檢查 4：permalink ──
  //    ⚠️ Threads 有時會在發布後延遲幾秒才給 permalink → 沒有不算錯，
  //    但一定要記錄下來（Isaac 抱怨過「沒有回覆」→ 其實是 permalink 沒抓到）。
  if (!result.permalink) {
    problems.push('permalink 尚未回傳（Threads 可能延遲，可稍後重查）');
  }

  // permalink 缺失只是提示，不是硬錯 → 分開算
  const hardProblems = problems.filter(
    (p) => !p.startsWith('permalink 尚未回傳')
  );
  result.ok = hardProblems.length === 0;
  return result;
}

/**
 * 從 dispatcher 的 job 推導「預期」值。
 *
 * ⚠️ 關鍵：**不能靠副檔名**判斷媒體型別（素材 URL 可能沒有副檔名）。
 *    判斷順序：
 *      1. media_urls 有 2 張以上 → 輪播（CAROUSEL_ALBUM）
 *      2. media_urls 有 1 張 → IMAGE
 *      3. media_path 是影片副檔名 → VIDEO
 *      4. 都不符 → TEXT_POST
 *
 * ⭐ 2026-12-28：**qr_code_url 也要算進去**。
 *    舊版只讀 media_urls → 產品篇的賣場 QR 不在預期內
 *    → 發布後驗證會誤報「媒體數量不符」（實際多一張 QR）。
 */
export function expectedMediaForJob(
  job: {
    media_url?: string | null;
    media_urls?: string[] | null;
    media_path?: string | null;
    qr_code_url?: string | null;
  },
  /**
   * ⭐ 已由 DB 判定過的影片網址（`resolveJobMedia()` 的結果）
   *
   * 為什麼需要這個參數
   * ------------------
   * 甘田的素材走 `/api/social/media/<id>` → **沒有副檔名**。
   * → 只看副檔名會把影片誤判成 IMAGE → 發布後驗證比對 `media_type`
   *   就會「預期 IMAGE、實際 VIDEO」→ **成功的影片貼文被轉 needs_review**。
   *
   * ⚠️ 這裡刻意跟 dispatcher 的路由順序**完全對齊**：
   *   dispatcher（Threads）：media 圖 >= 2 → CAROUSEL；影片 → VIDEO；圖 → IMAGE；→ TEXT
   *   本函式：total >= 2 → CAROUSEL；影片 → VIDEO；total === 1 → IMAGE；→ TEXT_POST
   */
  knownVideoUrl?: string | null
): { type: ExpectedMediaType; count: number } {
  const urls = (job.media_urls ?? []).filter(Boolean);

  // ⭐ QR Code 是「最後一張圖」→ 要算進媒體數量
  const qr = job.qr_code_url;
  const hasQr = !!qr && !urls.includes(qr);
  const total = urls.length + (hasQr ? 1 : 0);

  if (total >= 2) return { type: 'CAROUSEL_ALBUM', count: total };

  // ⭐ 影片優先於圖片（影片草稿的配圖清單是空的）
  if (knownVideoUrl) return { type: 'VIDEO', count: 1 };

  if (total === 1) return { type: 'IMAGE', count: 1 };

  const path = job.media_path ?? '';
  if (/\.(mp4|mov|m4v|webm)(\?|$)/i.test(path)) return { type: 'VIDEO', count: 1 };

  const url = job.media_url ?? '';
  if (/\.(mp4|mov|m4v|webm)(\?|$)/i.test(url)) return { type: 'VIDEO', count: 1 };

  if (url) return { type: 'IMAGE', count: 1 };
  return { type: 'TEXT_POST', count: 0 };
}
