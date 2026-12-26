/**
 * 內容去重（dedup）測試
 *
 * ⭐ 2026-12-26 新增。
 *
 * 測什麼
 * ------
 * 1. normalizeCaption —— 去 marker、去多餘空白、統一大小寫
 * 2. normalizeMediaList —— 排序、去重、去掉 query string
 * 3. computeContentSignature —— 相同內容 → 相同簽章；不同內容 → 不同簽章
 * 4. checkAlreadyPublished —— 比對帳號近期貼文，抓到重複就擋
 * 5. findExistingJobBySignature —— 真實 Neon DB
 */

import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  checkAlreadyPublished,
  computeContentSignature,
  findExistingJobBySignature,
  normalizeCaption,
  normalizeMediaList,
  shortSignature,
} from '@/lib/social/dedup';

afterAll(async () => {
  await pool.end();
});

describe('normalizeCaption', () => {
  it('去掉草稿 marker', () => {
    expect(normalizeCaption('[TH] 你好')).toBe('你好');
    expect(normalizeCaption('[FB] 你好')).toBe('你好');
  });

  it('多餘空白（含全形）收斂成單一空白', () => {
    expect(normalizeCaption('  你好   世界  ')).toBe('你好 世界');
    expect(normalizeCaption('你好　世界')).toBe('你好 世界');
    expect(normalizeCaption('你好\n\n世界')).toBe('你好 世界');
  });

  it('統一大小寫', () => {
    expect(normalizeCaption('Hello World')).toBe('hello world');
  });

  it('空值 → 空字串', () => {
    expect(normalizeCaption(null)).toBe('');
    expect(normalizeCaption(undefined)).toBe('');
    expect(normalizeCaption('')).toBe('');
  });
});

describe('normalizeMediaList', () => {
  it('排序（順序不影響是否為同一則）', () => {
    expect(normalizeMediaList(['b.jpg', 'a.jpg'])).toEqual([
      'a.jpg',
      'b.jpg',
    ]);
  });

  it('去重', () => {
    expect(normalizeMediaList(['a.jpg', 'a.jpg'])).toEqual(['a.jpg']);
  });

  it('去掉 query string', () => {
    expect(normalizeMediaList(['a.jpg?v=2'])).toEqual(['a.jpg']);
  });

  it('media_urls 空 → 用 media_url', () => {
    expect(normalizeMediaList(null, 'x.jpg')).toEqual(['x.jpg']);
    expect(normalizeMediaList([], 'x.jpg')).toEqual(['x.jpg']);
  });

  it('兩個都空 → 空陣列', () => {
    expect(normalizeMediaList(null, null)).toEqual([]);
  });
});

describe('computeContentSignature', () => {
  it('完全相同的內容 → 相同簽章', () => {
    const a = computeContentSignature('你好', ['a.jpg'], null);
    const b = computeContentSignature('你好', ['a.jpg'], null);
    expect(a).toBe(b);
  });

  it('媒體順序不同 → 相同簽章（同一則圖文）', () => {
    const a = computeContentSignature('你好', ['a.jpg', 'b.jpg'], null);
    const b = computeContentSignature('你好', ['b.jpg', 'a.jpg'], null);
    expect(a).toBe(b);
  });

  it('只有 marker 與空白不同 → 相同簽章', () => {
    const a = computeContentSignature('[TH] 你好 世界', null, null);
    const b = computeContentSignature('你好   世界', null, null);
    expect(a).toBe(b);
  });

  it('文字不同 → 不同簽章', () => {
    const a = computeContentSignature('你好', null, null);
    const b = computeContentSignature('再見', null, null);
    expect(a).not.toBe(b);
  });

  it('媒體不同 → 不同簽章', () => {
    const a = computeContentSignature('你好', ['a.jpg'], null);
    const b = computeContentSignature('你好', ['b.jpg'], null);
    expect(a).not.toBe(b);
  });

  it('shortSignature 取前 16 碼', () => {
    const s = computeContentSignature('你好', null, null);
    expect(shortSignature(s)).toHaveLength(16);
    expect(shortSignature(s)).toBe(s.slice(0, 16));
  });
});

describe('checkAlreadyPublished', () => {
  it('近期貼文沒有相同內容 → 不擋', async () => {
    const r = await checkAlreadyPublished(
      '新內容',
      null,
      null,
      async () => [{ text: '完全不同的舊貼文', mediaUrls: null }]
    );
    expect(r.duplicate).toBe(false);
  });

  it('近期貼文有相同內容 → 擋下', async () => {
    const r = await checkAlreadyPublished(
      '重複的內容',
      null,
      null,
      async () => [{ text: '重複的內容', mediaUrls: null }]
    );
    expect(r.duplicate).toBe(true);
    expect(r.matched?.text).toBe('重複的內容');
  });

  it('marker 差異不算重複內容被視為相同 → 擋下', async () => {
    const r = await checkAlreadyPublished(
      '[TH] 同一則',
      null,
      null,
      async () => [{ text: '同一則', mediaUrls: null }]
    );
    expect(r.duplicate).toBe(true);
  });

  it('抓取失敗 → 不擋（寧可漏擋也不要卡住發布）', async () => {
    const r = await checkAlreadyPublished('x', null, null, async () => {
      throw new Error('network down');
    });
    expect(r.duplicate).toBe(false);
  });

  it('沒有近期貼文 → 不擋', async () => {
    const r = await checkAlreadyPublished('x', null, null, async () => []);
    expect(r.duplicate).toBe(false);
  });
});

describe('findExistingJobBySignature（真實 Neon DB）', () => {
  it('沒有相符 → null', async () => {
    const r = await findExistingJobBySignature(
      'threads',
      'DEDUP_TEST_ACCOUNT',
      'ffffffffffffffff',
      null
    );
    expect(r).toBeNull();
  });

  it('排除自己的 id', async () => {
    const sig = shortSignature(computeContentSignature('x', null, null));
    const r = await findExistingJobBySignature(
      'threads',
      'DEDUP_TEST_ACCOUNT',
      sig,
      999999
    );
    expect(r).toBeNull();
  });
});
