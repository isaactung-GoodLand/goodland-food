/**
 * 社群平台的文字長度計算
 *
 * ⭐ 2026-12-26：**這裡的規則是實測出來的，不是照抄官方文件。**
 *
 * 為什麼要自己實測：
 *   Meta 官方文件（developers.facebook.com/documentation/threads/posts，
 *   Updated: Dec 9, 2026）寫：
 *     > Text posts are limited to 500 characters.
 *     > Emojis are counted as the number of UTF-8 bytes.
 *
 *   但實測（scripts/probe-threads-text-limit.ts，只建立容器不發布）結果與第二句矛盾：
 *
 *   | 測試內容              | code points | UTF-8 bytes | 結果 |
 *   |-----------------------|-------------|-------------|------|
 *   | 中文 500 字           | 500         | 1500        | ✅ 接受 |
 *   | 中文 501 字           | 501         | 1503        | ❌ 拒絕 |
 *   | ASCII 500 / 501       | 500/501     | 500/501     | ✅/❌    |
 *   | 😀 × 500（1 cp）      | 500         | 2000        | ✅ 接受 |
 *   | 😀 × 501              | 501         | 2004        | ❌ 拒絕 |
 *   | 🇹🇼 × 250（2 cp/個）  | 500         | 2000        | ✅ 接受 |
 *   | 🇹🇼 × 251             | 502         | 2008        | ❌ 拒絕 |
 *   | ❤️ × 250（2 cp/個）   | 500         | 1500        | ✅ 接受 |
 *   | ❤️ × 251             | 502         | 1506        | ❌ 拒絕 |
 *   | 1️⃣ × 166（3 cp/個）  | 498         | 1162        | ✅ 接受 |
 *   | 1️⃣ × 167             | 501         | 1169        | ❌ 拒絕 |
 *   | 👨‍👩‍👧 × 167（5 cp/個）| 835        | 3006        | ❌ 拒絕 |
 *   | 中文 250 + ❤️ 125     | 500         | 1500        | ✅ 接受 |
 *   | 中文 250 + ❤️ 126     | 502         | 1506        | ❌ 拒絕 |
 *
 *   錯誤訊息固定為：
 *     "Param text must be at most 500 characters long."（THApiException code 100）
 *
 *   → 結論：**上限是 500 個 code points**。
 *     - 中文 1 字 = 1（不是 3 bytes）
 *     - 😀 = 1
 *     - 🇹🇼 = 2（regional indicator 不合併）
 *     - ❤️ = 2（含變色 selector VS16）
 *     - 1️⃣ = 3（含 keycap 結合字元）
 *     - 👨‍👩‍👧 = 5（ZWJ 序列**不**合併成 1 個 grapheme）
 *
 *   ⚠️ 所以官方那句「emoji 按 UTF-8 bytes 算」是錯的／過時的，
 *      照它實作會讓中文貼文被砍掉 2/3（166 字就發不出去）。
 *   ⚠️ 也不是 grapheme cluster 計數（官方連結指向 grapheme-splitter，
 *      但實測 ZWJ 序列與 keycap 都是按 code points 算）。
 *
 * 實作：用 Array.from() 取 code point 陣列 → length 即字元數。
 *      這跟 Instagram 的 truncateCaption() 同一套規則。
 */

/**
 * 文字的字元數（code points）。
 *
 * 與 Buffer.byteLength() 的差別：
 *   - '茶'.length === 1，Buffer.byteLength('茶') === 3
 *   - '😀'.length === 2（UTF-16 code unit），Array.from('😀').length === 1
 */
export function charLength(text: string | null | undefined): number {
  if (!text) return 0;
  return Array.from(text).length;
}

/**
 * 截斷到指定的字元數上限。
 *
 * 不會切斷 surrogate pair（用 Array.from 先拆成 code point）。
 *
 * @param text 原文
 * @param limit 字元上限
 * @returns 截斷後的文字 + 是否真的截斷了
 */
export function truncateToChars(
  text: string | null | undefined,
  limit: number
): { text: string; truncated: boolean } {
  const src = text ?? '';
  const chars = Array.from(src);
  if (chars.length <= limit) return { text: src, truncated: false };
  return { text: chars.slice(0, limit).join(''), truncated: true };
}
