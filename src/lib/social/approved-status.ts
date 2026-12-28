/**
 * 社群貼文的「已核准」狀態定義 —— **單一事實來源**
 *
 * ⭐ 2026-12-28 Isaac：「排程中只顯示核準的內容, 未核準的不要顯示」
 *
 * 為什麼要抽出來
 * ------------
 * 行事曆 API（`/admin/api/social/calendar`，server）與行事曆頁面
 * （`/app/admin/social/calendar/page.tsx`，client）**都要用同一份定義**
 * → 放在這裡 → 兩邊 import 同一個來源 → 不會漂移。
 *
 * ⚠️ 不能直接從 route.ts import（route 是 server-only，會把 server 程式碼
 *    拉進 client bundle）→ 所以放這個獨立模組。
 *
 * 「已核准」的定義（對齊 dispatcher 的實際行為）
 * ----------------------------------------------
 *   - `approved`   → 已核准、等待排程時間到 → dispatcher 會送出
 *   - `publishing` → dispatcher 正在送 → 已核准
 *   - `published`  → 已送出去 → 已核准（要看到歷史）
 *
 * ⚠️ **不包括** `needs_review`
 *   它代表「曾經核准過，但發布失敗需要人處理」→ 沒有真的送出去
 *   → 放在排程表上會讓人誤以為「已經排好了」，實際上卡住沒發。
 *
 * ⚠️ 不包括 `draft` / `rejected` → 未核准。
 */
export const APPROVED_STATUSES = [
  'approved',
  'publishing',
  'published',
] as const;

export type ApprovedStatus = (typeof APPROVED_STATUSES)[number];

/** 這個狀態算不算「已核准」 */
export function isApprovedStatus(status: string): boolean {
  return (APPROVED_STATUSES as readonly string[]).includes(status);
}
