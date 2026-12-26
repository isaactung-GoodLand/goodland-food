/**
 * 文字長度計算的測試
 *
 * ⭐ 2026-12-26 實測（scripts/probe-threads-text-limit.ts，只建立容器不發布）發現：
 *   Meta 官方文件寫「Text posts are limited to 500 characters」，
 *   但同一頁又寫「Emojis are counted as the number of UTF-8 bytes」——
 *   照 bytes 實作會讓中文貼文被砍到 166 字（3 倍嚴苛），
 *   而且發布時會**自動截斷** → 內容被腰斬還不會報錯。
 *
 * 實測結果：
 *   中文 500 字（1500 bytes）→ ✅ 接受
 *   中文 501 字（1503 bytes）→ ❌ "Param text must be at most 500 characters long."
 *   ASCII 500 → ✅ / 501 → ❌
 *   😀 × 500（1 code point）→ ✅ / × 501 → ❌
 *   🇹🇼 × 250（2 code points）→ ✅ / × 251 → ❌
 *   👨‍👩‍👧 × 250（5 code points, ZWJ）→ ❌（不算 1 個 grapheme）
 *   ❤️ × 500（2 code points, 變色 selector）→ ❌
 *   1️⃣ × 500（3 code points, keycap）→ ❌
 *
 * → 規則是 **code points 計數**，不是 bytes、不是 grapheme cluster。
 */

import { describe, expect, it } from 'vitest';
import { charLength, truncateToChars } from '@/lib/social/text-length';

describe('text-length', () => {
  it('中文 1 字 = 1 字元（不是 3 bytes）', () => {
    expect(charLength('茶')).toBe(1);
    expect(charLength('茶'.repeat(500))).toBe(500);
    expect(charLength('茶'.repeat(501))).toBe(501);
  });

  it('ASCII 1 字 = 1 字元', () => {
    expect(charLength('a'.repeat(500))).toBe(500);
  });

  it('單 code point emoji = 1 字元', () => {
    expect(charLength('😀')).toBe(1);
    expect(charLength('😀'.repeat(500))).toBe(500);
  });

  it('國旗算 2 個 code point（regional indicator 不合併）', () => {
    // 🇹🇼 = 2 regional indicators
    // 實測：🇹🇼 × 250（500 cp）✅ / × 251（502 cp）❌ → 算 2 個，不是 1 個
    expect(charLength('🇹🇼')).toBe(2);
    expect(charLength('🇹🇼'.repeat(250))).toBe(500);
    expect(charLength('🇹🇼'.repeat(251))).toBe(502);
  });

  it('ZWJ 序列不合併成 1 個 grapheme', () => {
    // 👨‍👩‍👧 = 5 code points（3 人 + 2 ZWJ）
    expect(charLength('👨‍👩‍👧')).toBe(5);
  });

  it('變色 selector 算 2 字元', () => {
    // ❤️ = U+2764 + U+FE0F
    expect(charLength('❤️')).toBe(2);
  });

  it('keycap 算 3 字元', () => {
    // 1️⃣ = 1 + FE0F + 20E3
    expect(charLength('1️⃣')).toBe(3);
  });

  it('空字串 = 0', () => {
    expect(charLength('')).toBe(0);
    expect(charLength(null)).toBe(0);
    expect(charLength(undefined)).toBe(0);
  });

  it('truncateToChars 不會切斷 surrogate pair', () => {
    const src = '😀'.repeat(10);
    const { text, truncated } = truncateToChars(src, 5);
    expect(truncated).toBe(true);
    expect(charLength(text)).toBe(5);
    // 切完仍是完整的 emoji（沒有 U+FFFD）
    expect(text).not.toContain('\uFFFD');
  });

  it('truncateToChars 在上限內 → 不截斷', () => {
    const { text, truncated } = truncateToChars('茶'.repeat(500), 500);
    expect(truncated).toBe(false);
    expect(text).toBe('茶'.repeat(500));
  });

  it('truncateToChars 超過上限 → 精確切在上限', () => {
    const { text, truncated } = truncateToChars('茶'.repeat(501), 500);
    expect(truncated).toBe(true);
    expect(charLength(text)).toBe(500);
  });

  it('實測矩陣：上限就是 500 個 code points', () => {
    // 這是 2026-12-26 實測（scripts/probe-threads-text-limit.ts）的完整結果
    const cases: Array<{ label: string; text: string; accepted: boolean }> = [
      { label: '中文 500', text: '茶'.repeat(500), accepted: true },
      { label: '中文 501', text: '茶'.repeat(501), accepted: false },
      { label: 'ASCII 500', text: 'a'.repeat(500), accepted: true },
      { label: 'ASCII 501', text: 'a'.repeat(501), accepted: false },
      { label: '😀 × 500', text: '😀'.repeat(500), accepted: true },
      { label: '😀 × 501', text: '😀'.repeat(501), accepted: false },
      { label: '🇹🇼 × 250', text: '🇹🇼'.repeat(250), accepted: true },
      { label: '🇹🇼 × 251', text: '🇹🇼'.repeat(251), accepted: false },
      { label: '❤️ × 250', text: '❤️'.repeat(250), accepted: true },
      { label: '❤️ × 251', text: '❤️'.repeat(251), accepted: false },
      { label: 'keycap × 166', text: '1️⃣'.repeat(166), accepted: true },
      { label: 'keycap × 167', text: '1️⃣'.repeat(167), accepted: false },
      { label: 'ZWJ × 167', text: '👨‍👩‍👧'.repeat(167), accepted: false },
      { label: '中文 250 + ❤️ 125', text: '茶'.repeat(250) + '❤️'.repeat(125), accepted: true },
      { label: '中文 250 + ❤️ 126', text: '茶'.repeat(250) + '❤️'.repeat(126), accepted: false },
      { label: '中文 498 + emoji 1', text: '茶'.repeat(498) + '😀', accepted: true },
      { label: '中文 500 + emoji 1', text: '茶'.repeat(500) + '😀', accepted: false },
    ];

    for (const c of cases) {
      const n = charLength(c.text);
      // 官方規則：code points ≤ 500 → 接受
      expect(n <= 500, `${c.label}: ${n} cp`).toBe(c.accepted);
    }
  });

  it('與 Buffer.byteLength 的差異（記錄實測發現）', () => {
    // 這是 bug 的根由：bytes 會把中文算成 3 倍
    expect(Buffer.byteLength('茶', 'utf8')).toBe(3);
    expect(charLength('茶')).toBe(1);
  });
});
