/**
 * 核准前檢查邏輯的測試
 *
 * validateForApproval 是「人工核准閘門」的一部分 ——
 * 內容空的、排定時間在過去的，都不該被核准成 approved。
 */

import { describe, it, expect } from 'vitest';
import { validateForApproval } from '@/lib/social/queue';

describe('validateForApproval', () => {
  it('caption 有內容 → 可核准', () => {
    const r = validateForApproval({
      platform: 'threads',
      caption: '測試貼文',
      media_url: null,
      media_path: null,
    });
    expect(r.ok).toBe(true);
  });

  it('caption 與 media 皆空 → 不可核准', () => {
    const r = validateForApproval({
      platform: 'threads',
      caption: '   ',
      media_url: null,
      media_path: null,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('內容為空');
  });

  it('Instagram 沒有 media_url → 不可核准（IG 一定要公開 URL）', () => {
    const r = validateForApproval({
      platform: 'instagram',
      caption: '有文字但沒圖',
      media_url: null,
      media_path: null,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('Instagram');
  });

  it('Facebook 沒有任何媒體 → 不可核准', () => {
    const r = validateForApproval({
      platform: 'facebook',
      caption: '只有文字',
      media_url: null,
      media_path: null,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('Facebook');
  });

  it('排定時間在過去 → 不可核准', () => {
    const past = new Date(Date.now() - 60_000);
    const r = validateForApproval(
      {
        platform: 'threads',
        caption: '測試',
        media_url: null,
        media_path: null,
      },
      past
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('不得早於當下');
  });

  it('排定時間在未來 → 可核准', () => {
    const future = new Date(Date.now() + 60 * 60_000);
    const r = validateForApproval(
      {
        platform: 'threads',
        caption: '測試',
        media_url: null,
        media_path: null,
      },
      future
    );
    expect(r.ok).toBe(true);
  });

  it('排定時間格式無效 → 不可核准', () => {
    const r = validateForApproval(
      {
        platform: 'threads',
        caption: '測試',
        media_url: null,
        media_path: null,
      },
      new Date('not-a-date')
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('格式無效');
  });

  it('Threads 純文字（有 caption 無媒體）→ 可核准', () => {
    const r = validateForApproval({
      platform: 'threads',
      caption: 'Threads 主要就是純文字',
      media_url: null,
      media_path: null,
    });
    expect(r.ok).toBe(true);
  });

  it('Threads 圖文貼文（有 caption 有圖）→ 可核准', () => {
    const r = validateForApproval({
      platform: 'threads',
      caption: '圖文',
      media_url: 'https://example.com/a.jpg',
      media_path: null,
    });
    expect(r.ok).toBe(true);
  });
});
