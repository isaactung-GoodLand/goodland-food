/**
 * 跨平台限制（最大公因數）測試 — 2026-12-27
 *
 * Isaac：「要注意不同平台的限制，比如字數，媒體等等的」
 *        「以最大公因數來建立」
 *
 * → 一鍵核准三平台時，內容必須**同時**滿足所有勾選平台的限制
 * → 取交集（最嚴的那個）
 */

import { describe, it, expect } from 'vitest';
import {
  ALL_PLATFORMS,
  PLATFORM_CONSTRAINTS,
  checkGroupConstraints,
  intersectionConstraints,
  type SocialPlatform,
} from '@/lib/social/platform-constraints';
import { charLength } from '@/lib/social/text-length';

describe('跨平台限制（最大公因數 = 交集）', () => {
  it('各平台限制值符合實測', () => {
    // Threads 500 是實測值（code points），不是官方文件的 bytes
    expect(PLATFORM_CONSTRAINTS.threads.maxCaptionChars).toBe(500);
    expect(PLATFORM_CONSTRAINTS.facebook.maxCaptionChars).toBe(2200);
    expect(PLATFORM_CONSTRAINTS.instagram.maxCaptionChars).toBe(2200);

    // 圖片張數
    expect(PLATFORM_CONSTRAINTS.threads.maxImages).toBe(20);
    expect(PLATFORM_CONSTRAINTS.facebook.maxImages).toBe(10);
    expect(PLATFORM_CONSTRAINTS.instagram.maxImages).toBe(20);

    // IG 需要媒體，Threads/FB 不需要
    expect(PLATFORM_CONSTRAINTS.instagram.requiresMedia).toBe(true);
    expect(PLATFORM_CONSTRAINTS.threads.requiresMedia).toBe(false);
    expect(PLATFORM_CONSTRAINTS.facebook.requiresMedia).toBe(false);
  });

  it('三平台交集 → 字數取最小（Threads 500）', () => {
    const c = intersectionConstraints(['threads', 'facebook', 'instagram']);
    expect(c.maxCaptionChars).toBe(500);
  });

  it('三平台交集 → 圖片張數上限取最小（FB 10）', () => {
    const c = intersectionConstraints(['threads', 'facebook', 'instagram']);
    expect(c.maxImages).toBe(10);
  });

  it('三平台交集 → 影片長度取最小（FB 90 秒）', () => {
    const c = intersectionConstraints(['threads', 'facebook', 'instagram']);
    expect(c.maxVideoSeconds).toBe(90);
  });

  it('三平台交集 → 影片大小取最小（IG 300MB）', () => {
    const c = intersectionConstraints(['threads', 'facebook', 'instagram']);
    expect(c.maxVideoBytes).toBe(300 * 1024 * 1024);
  });

  it('只要勾 IG → 就需要媒體', () => {
    const c = intersectionConstraints(['instagram']);
    expect(c.requiresMedia).toBe(true);
  });

  it('只勾 Threads + FB → 不需要媒體', () => {
    const c = intersectionConstraints(['threads', 'facebook']);
    expect(c.requiresMedia).toBe(false);
  });

  it('只勾 FB → 字數上限是 2200（自己的限制）', () => {
    const c = intersectionConstraints(['facebook']);
    expect(c.maxCaptionChars).toBe(2200);
    expect(c.maxImages).toBe(10);
  });

  it('沒勾任何平台 → 用所有平台的最嚴限制（寧可擋不要漏）', () => {
    const c = intersectionConstraints([]);
    const all = intersectionConstraints(ALL_PLATFORMS);
    expect(c).toEqual(all);
    expect(c.maxCaptionChars).toBe(500);
  });

  describe('checkGroupConstraints', () => {
    const IMG = 'https://goodland-food.vercel.app/threads/culture_c1.jpg';

    it('文字超過 500（Threads 限制）→ 不通過', () => {
      const long = '茶'.repeat(501);
      const r = checkGroupConstraints(long, [IMG], [
        'threads',
        'facebook',
        'instagram',
      ]);
      expect(r.ok).toBe(false);
      expect(r.reason).toContain('500');
    });

    it('文字剛好 500 → 通過', () => {
      const exact = '茶'.repeat(500);
      expect(charLength(exact)).toBe(500);
      const r = checkGroupConstraints(exact, [IMG], [
        'threads',
        'facebook',
        'instagram',
      ]);
      expect(r.ok).toBe(true);
    });

    it('emoji 也算 code points（500 個 emoji = 500 字）', () => {
      const emoji = '😀'.repeat(500);
      expect(charLength(emoji)).toBe(500);
      const r = checkGroupConstraints(emoji, [IMG], ['threads']);
      expect(r.ok).toBe(true);
    });

    it('只勾 FB → 2200 字也通過', () => {
      const long = '茶'.repeat(1500);
      const r = checkGroupConstraints(long, [IMG], ['facebook']);
      expect(r.ok).toBe(true);
    });

    it('勾了 IG 但沒媒體 → 不通過', () => {
      const r = checkGroupConstraints('短文', [], [
        'threads',
        'instagram',
      ]);
      expect(r.ok).toBe(false);
      expect(r.reason).toContain('instagram');
      expect(r.reason).toContain('媒體');
    });

    it('只勾 Threads 且沒媒體 → 通過（純文字可以）', () => {
      const r = checkGroupConstraints('短文', [], ['threads']);
      expect(r.ok).toBe(true);
    });

    it('媒體超過 10 張（三平台交集上限）→ 不通過', () => {
      const many = Array.from({ length: 11 }, (_, i) => `${IMG}?i=${i}`);
      const r = checkGroupConstraints('短文', many, [
        'threads',
        'facebook',
        'instagram',
      ]);
      expect(r.ok).toBe(false);
      expect(r.reason).toContain('10');
    });

    it('只有 IG 勾選 → 最多 20 張', () => {
      const many = Array.from({ length: 15 }, (_, i) => `${IMG}?i=${i}`);
      const r = checkGroupConstraints('短文', many, ['instagram']);
      expect(r.ok).toBe(true);
    });

    it('回報 details 給 UI 用', () => {
      const r = checkGroupConstraints('短文', [IMG], ['threads', 'instagram']);
      expect(r.details.captionChars).toBe(2);
      expect(r.details.maxCaptionChars).toBe(500);
      expect(r.details.imageCount).toBe(1);
      expect(r.details.requiresMedia).toBe(true);
    });
  });
});
