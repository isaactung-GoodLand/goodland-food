/**
 * 自回串文案的測試
 *
 * 覆蓋 Isaac 的三條要求：
 *   1. 第一句是問句（鉤住觀眾）
 *   2. 第一人稱訴說
 *   3. 文青風（不留白話結論、留可接的點）
 *
 * 加上 playbook 的硬規則：
 *   - 留言 > 8 字才有意義
 *   - ≤ 500 字元（實測是字元不是 bytes）
 *   - 結尾要是問句（否則讀者無話可接）
 */

import { describe, expect, it } from 'vitest';
import {
  buildReplyText,
  deriveTopic,
  REPLY_TEMPLATES,
  validateReplyText,
} from '@/lib/social/reply-copy';
import { charLength } from '@/lib/social/text-length';

const CAPTION = `有客人買了很大品牌的茶葉，說怎麼泡都出不來港式奶茶味。

不是茶不好。是配方不對。

港式奶茶的味，決定在兩個比例。`;

describe('reply-copy', () => {
  it('第一句一定是問句', () => {
    for (const role of ['supplement', 'reflect'] as const) {
      for (let seed = 0; seed < 12; seed++) {
        const { text } = buildReplyText(CAPTION, role, seed);
        const firstLine = text.split('\n').map((l) => l.trim()).filter(Boolean)[0];
        expect(firstLine, `${role}/${seed}: ${firstLine}`).toMatch(/[?？]$/);
      }
    }
  });

  it('有第一人稱', () => {
    for (const role of ['supplement', 'reflect'] as const) {
      for (let seed = 0; seed < 12; seed++) {
        const { text } = buildReplyText(CAPTION, role, seed);
        expect(text).toMatch(/[我咱]/);
      }
    }
  });

  it('結尾是問句（留一個可接的點）', () => {
    for (const role of ['supplement', 'reflect'] as const) {
      for (let seed = 0; seed < 12; seed++) {
        const { text } = buildReplyText(CAPTION, role, seed);
        const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
        expect(lines[lines.length - 1]).toMatch(/[?？]/);
      }
    }
  });

  it('字數 > 8 且 ≤ 500 字元', () => {
    for (const role of ['supplement', 'reflect'] as const) {
      for (let seed = 0; seed < 12; seed++) {
        const { text } = buildReplyText(CAPTION, role, seed);
        const chars = charLength(text);
        expect(chars).toBeGreaterThan(8);
        expect(chars).toBeLessThanOrEqual(500);
      }
    }
  });

  it('validateReplyText 對所有模板產出都回報無問題', () => {
    for (const role of ['supplement', 'reflect'] as const) {
      for (let seed = 0; seed < 12; seed++) {
        const { text } = buildReplyText(CAPTION, role, seed);
        expect(validateReplyText(text), `role=${role} seed=${seed}\n${text}`).toEqual([]);
      }
    }
  });

  it('validateReplyText 能抓到違規', () => {
    // 第一句不是問句
    expect(
      validateReplyText('這是一段沒有問句也沒有第一人稱的純說明文字內容測試用例')
    ).not.toEqual([]);

    // 空字串
    expect(validateReplyText('')).toContain('回覆是空的');

    // 通用勵志話
    expect(validateReplyText('你說對了嗎？\n\n我以前也覺得努力就有回報。\n\n繼續努力就對了？')).toContain(
      '含通用勵志話 → 零留言'
    );
  });

  it('相同 seed 得到相同結果（可重現）', () => {
    const a = buildReplyText(CAPTION, 'supplement', 3);
    const b = buildReplyText(CAPTION, 'supplement', 3);
    expect(a.text).toBe(b.text);
    expect(a.templateId).toBe(b.templateId);
  });

  it('不同 role 用不同模板庫', () => {
    const sup = buildReplyText(CAPTION, 'supplement', 0);
    const ref = buildReplyText(CAPTION, 'reflect', 0);
    expect(sup.templateId.startsWith('sup-')).toBe(true);
    expect(ref.templateId.startsWith('ref-')).toBe(true);
  });

  it('deriveTopic 從主貼推導主題短語', () => {
    expect(deriveTopic(CAPTION)).toBe('港式奶茶味');
    // 沒有內容 → fallback
    expect(deriveTopic('')).toBe('這件事');
    expect(deriveTopic('我')).toBe('這件事');
  });

  it('主題短語不含前綴空白', () => {
    for (const tpl of REPLY_TEMPLATES) {
      expect(tpl.body).not.toMatch(/[ \t]{2,}/);
      expect(tpl.hook.trim()).toBe(tpl.hook);
    }
  });
});
