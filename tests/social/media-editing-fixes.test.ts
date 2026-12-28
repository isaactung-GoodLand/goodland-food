/**
 * 2026-12-28「貼文沒法加圖片/影片」的回歸測試
 *
 * 這組測試涵蓋六個實測 bug 的修法：
 *
 *   A. 群組卡片沒有媒體編輯 UI → 29/48 筆草稿卡住
 *      （前端，見 page.tsx；這裡測後端的群組媒體 API）
 *   B. 前端 charLen 用 TextEncoder（bytes）→ 中文貼文誤判超標
 *   C. QR Code 從來沒被加進發布媒體清單 → 產品篇的賣場 QR 不會發出去
 *   D. 影片判定只看副檔名 → 素材 route（/api/social/media/<id>）的影片被當圖片
 *   E. 圖片草稿改成影片 → Postgres「multiple assignments to same column」
 *   F. 刪除 QR 無法生效（null 被忽略）
 */

import { describe, it, expect } from 'vitest';

// ─────────────────────────────────────────────────────────────
// C + D：草稿媒體的解析（單一事實來源）
// ─────────────────────────────────────────────────────────────
import { resolveJobMedia } from '@/lib/social/job-media';
import { mediaKindFromUrl } from '@/lib/social/media-kind';

describe('resolveJobMedia —— QR 一定要附加到媒體清單最後', () => {
  it('把 qr_code_url 附加在最後一張（Bug C 的核心）', async () => {
    const media = await resolveJobMedia({
      media_urls: ['https://example.com/a.jpg'],
      qr_code_url: 'https://example.com/qr.png',
    });
    expect(media.images).toEqual([
      'https://example.com/a.jpg',
      'https://example.com/qr.png',
    ]);
  });

  it('沒有 media_urls 時，QR 本身就是那一張', async () => {
    const media = await resolveJobMedia({
      media_urls: [],
      qr_code_url: 'https://example.com/qr.png',
    });
    expect(media.images).toEqual(['https://example.com/qr.png']);
    expect(media.imageCount).toBe(1);
  });

  it('QR 已在 media_urls 裡 → 不重複', async () => {
    const media = await resolveJobMedia({
      media_urls: [
        'https://example.com/a.jpg',
        'https://example.com/qr.png',
      ],
      qr_code_url: 'https://example.com/qr.png',
    });
    expect(media.images).toEqual([
      'https://example.com/a.jpg',
      'https://example.com/qr.png',
    ]);
  });

  it('去重（同一張圖不重複出現）', async () => {
    const media = await resolveJobMedia({
      media_urls: ['https://example.com/a.jpg', 'https://example.com/a.jpg'],
    });
    expect(media.images).toEqual(['https://example.com/a.jpg']);
  });

  it('沒有 qr_code_url → 圖片數不變（文化篇不會多一張）', async () => {
    const media = await resolveJobMedia({
      media_urls: ['https://example.com/a.jpg'],
      qr_code_url: null,
    });
    expect(media.imageCount).toBe(1);
  });
});

describe('resolveJobMedia —— 影片不能當配圖（Bug D）', () => {
  it('media_url 是影片 → 走 video，不進圖片清單', async () => {
    const media = await resolveJobMedia(
      {
        media_urls: [],
        media_url: 'https://example.com/clip.mp4',
      },
      async () => 'video'
    );
    expect(media.video).toBe('https://example.com/clip.mp4');
    expect(media.images).toEqual([]);
  });

  it('素材 route 的影片（沒有副檔名）→ 靠查 DB 判定為 video', async () => {
    // 🔴 這是 Bug D 的核心：只看副檔名會把它當成圖片
    const media = await resolveJobMedia(
      {
        media_urls: [],
        media_url: 'https://example.com/api/social/media/14',
      },
      async () => 'video'
    );
    expect(media.video).toBe('https://example.com/api/social/media/14');
    expect(media.images).toEqual([]);
  });

  it('素材 route 的圖片 → 配圖', async () => {
    const media = await resolveJobMedia(
      {
        media_urls: [],
        media_url: 'https://example.com/api/social/media/10',
      },
      async () => 'image'
    );
    expect(media.video).toBeNull();
    expect(media.images).toEqual([
      'https://example.com/api/social/media/10',
    ]);
  });

  it('media_urls 有圖 + media_url 是影片 → 圖跟影片分開', async () => {
    const media = await resolveJobMedia(
      {
        media_urls: ['https://example.com/a.jpg'],
        media_url: 'https://example.com/api/social/media/14',
      },
      async () => 'video'
    );
    expect(media.video).toBe('https://example.com/api/social/media/14');
    expect(media.images).toEqual(['https://example.com/a.jpg']);
  });

  it('media_path 是影片 → 走 video', async () => {
    const media = await resolveJobMedia({
      media_urls: [],
      media_path: '/tmp/clip.mov',
    });
    expect(media.video).toBe('/tmp/clip.mov');
  });
});

describe('mediaKindFromUrl —— 型別判斷', () => {
  it('影片副檔名', () => {
    expect(mediaKindFromUrl('https://x.com/a.mp4')).toBe('video');
    expect(mediaKindFromUrl('https://x.com/a.MOV')).toBe('video');
    expect(mediaKindFromUrl('https://x.com/a.webm')).toBe('video');
  });

  it('圖片副檔名', () => {
    expect(mediaKindFromUrl('https://x.com/a.jpg')).toBe('image');
    expect(mediaKindFromUrl('https://x.com/a.png')).toBe('image');
  });

  it('素材 route（沒有副檔名）→ unknown（要查 DB）', () => {
    expect(
      mediaKindFromUrl('https://x.com/api/social/media/14')
    ).toBe('unknown');
  });

  it('query string 不影響判斷', () => {
    expect(mediaKindFromUrl('https://x.com/a.mp4?token=abc')).toBe('video');
  });
});

// ─────────────────────────────────────────────────────────────
// B：字元數（code points，不是 bytes）
// ─────────────────────────────────────────────────────────────
import { charLength } from '@/lib/social/text-length';

describe('charLength —— 必須是字元數不是位元組數（Bug B）', () => {
  it('中文 10 字 = 10 字元（不是 30 bytes）', () => {
    const s = '冰室變茶餐廳';
    expect(charLength(s)).toBe(Array.from(s).length);
    expect(charLength(s)).toBeLessThan(
      new TextEncoder().encode(s).length
    );
  });

  it('中英混合', () => {
    const s = '奶茶不加糖 milk tea';
    expect(charLength(s)).toBe(Array.from(s).length);
  });

  it('emoji（代理對）算 1 個字元', () => {
    expect(charLength('👍')).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────
// E + F：updateDraft 的欄位賦值（Postgres multiple assignments）
// ─────────────────────────────────────────────────────────────
import { buildUpdateAssignments } from '@/lib/social/queue';

describe('buildUpdateAssignments —— 同欄位只能賦值一次（Bug E）', () => {
  it('同一欄位賦值兩次 → 只保留最後一個（不產生兩段 SQL）', () => {
    const sets = buildUpdateAssignments(
      [
        ['media_url', null],
        ['media_url', 'https://x.com/clip.mp4'],
      ],
      2
    );
    const mediaUrlSets = sets.filter((s: string) =>
      s.startsWith('media_url =')
    );
    expect(mediaUrlSets).toHaveLength(1);
  });

  it('不同欄位 → 各佔一段', () => {
    const sets = buildUpdateAssignments(
      [
        ['media_urls', '["a"]'],
        ['qr_code_url', 'https://x.com/qr.png'],
      ],
      2
    );
    expect(
      sets.filter((s: string) => s.startsWith('media_urls ='))
    ).toHaveLength(1);
    expect(
      sets.filter((s: string) => s.startsWith('qr_code_url ='))
    ).toHaveLength(1);
  });

  it('null 值要保留（刪除 QR / 刪除影片靠這個）', () => {
    const sets = buildUpdateAssignments([['qr_code_url', null]], 2);
    expect(sets).toEqual(['qr_code_url = $2']);
  });

  it('參數編號連續（$2, $3, ...）', () => {
    const sets = buildUpdateAssignments(
      [
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ],
      2
    );
    expect(sets).toEqual(['a = $2', 'b = $3', 'c = $4']);
  });
});
