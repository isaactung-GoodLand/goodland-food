/**
 * 貼文文字（caption）的共用處理 —— marker 剝除 + 字元數計算
 *
 * ⭐ 2026-12-29 抽出（審核台「文字不能修改」問題）
 *
 * 為什麼要抽成共用模組
 * ------------------
 * 同一件事（剝掉內部 marker、算實際會發出去的字元數）散落在四個地方：
 *   - src/lib/social/queue.ts            （寫回 DB 前剝 marker）
 *   - src/app/api/social/publish/[id]/route.ts （擋超標字數）
 *   - src/app/admin/api/social/drafts/route.ts  （審核台清單的字元數）
 *   - src/app/admin/social/page.tsx      （前端顯示用的字元數）
 *
 * → 三份實作各算各的 → 顯示 455 字但實際 179 字這種漂移會一直出現。
 * → 後端三份統一走這裡（單一事實來源）。
 *
 * ⚠️ 前端那份（page.tsx 的 charLen() / displayCaption()）**目前沒有改成 import**
 *    （前端是 client component，不能直接 import 這支 server 端模組；
 *     而且前端檔案正在另一條線改動，避免衝突）。
 *    → **兩邊必須保持一致**，規則如下：
 *
 *   1. 字元數 = code points = `Array.from(s).length`
 *      ⚠️ **不是 bytes**、不是 UTF-16 code units、不是 grapheme cluster。
 *         （實測見 src/lib/social/text-length.ts 的註解）
 *      ⚠️ 前端曾經寫成 `new TextEncoder().encode(s).length` → 那還是 bytes
 *         → 中文貼文顯示「455 / 500 字元」，實際只有 179 字 → 差 2.5 倍。
 *      → 前端若要改成 import 共用實作，必須保持 `Array.from(s).length`。
 *
 *   2. marker 剝除只剝**開頭**的 `[TH]`（含後續空白）。
 *      內文出現的 `[TH]` 不算（那是貼文內容本身）。
 *
 *   3. 字元數要**先剝 marker 再算** —— 因為 marker 是內部標記不是貼文內容，
 *      不該算進去（否則審核台顯示的字數會比實際發出去的少 4 個）。
 */

import { charLength } from './text-length';

/**
 * 排程冪等 marker（內部標記，不是貼文內容）。
 *
 * scripts/threads-daily-schedule.ts 靠 `caption.startsWith('[TH]')`
 * 判斷「今天的草稿已經建過了」→ 編輯時**不能**把它弄掉，
 * 否則排程隔天會重複建立草稿。
 *
 * ⚠️ 但它也**絕不能**出現在對外的貼文文字中 → dispatcher 層會剝掉它。
 */
export const DRAFT_MARKER = '[TH]';

/**
 * 剝掉排程 marker，只留真正的貼文文字。
 *
 * ⚠️ 空字串是**合法的**回傳值（不是 undefined / null）：
 *    「把貼文文字清空」是一個有效的編輯動作 → 必須真的回傳 '' 讓它寫進 DB。
 *    （若回傳 undefined，呼叫端會把整個欄位當成「沒改」而靜默失敗。）
 */
export function stripDraftMarker(caption: string | null | undefined): string {
  const src = caption ?? '';
  if (src.startsWith(DRAFT_MARKER)) {
    return src.slice(DRAFT_MARKER.length).replace(/^\s+/, '');
  }
  return src;
}

/**
 * 顯示用：剝掉開頭的內部 marker 與其後空白。
 *
 * 與 `stripDraftMarker()` 是**同一個操作**（單一事實來源）：
 *   marker 是內部標記，顯示給人看 / 算字數時都不該包含它。
 *
 * ⚠️ 前端 src/app/admin/social/page.tsx 的 `displayCaption()` 也是同一件事，
 *    規則必須一致（只剝開頭、連同後續空白）。
 *
 * @param caption 原始 caption（可能含 marker）
 * @returns 剝掉 marker 後的貼文文字（空字串 = 真的沒有文字）
 */
export function stripMarkerForDisplay(
  caption: string | null | undefined
): string {
  return stripDraftMarker(caption);
}

/**
 * 算貼文文字的字元數（= 實際會發出去的量）。
 *
 * ⚠️ 順序很重要：**先剝 marker，再算字元數**。
 *    marker 是內部標記，不算進去。
 *
 * ⚠️ 字元數 = code points（`Array.from(s).length`），
 *    **不是 bytes**。實測（scripts/probe-threads-text-limit.ts）：
 *      中文 1 字 = 1、😀 = 1、🇹🇼 = 2、❤️ = 2、1️⃣ = 3、👨‍👩‍👧 = 5。
 *    官方那句「emoji 按 UTF-8 bytes 算」是錯的／過時的，
 *    照它實作會讓中文貼文被砍掉 2/3（166 字就發不出去）。
 *
 * ⚠️ 前端 src/app/admin/social/page.tsx 的 `charLen()` 必須與這裡一致。
 *
 * @param caption 原始 caption（可能含 marker）
 * @returns 字元數（code points）
 */
export function countCaptionChars(caption: string | null | undefined): number {
  return charLength(stripMarkerForDisplay(caption));
}
