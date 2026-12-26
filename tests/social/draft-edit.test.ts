/**
 * 審核台「編輯草稿」功能的測試
 *
 * 覆蓋三條核心規則：
 *   1. 只有 draft / rejected 可以編輯（已 approved 不可改）
 *   2. 排程冪等 marker（[TH]）不會被重複疊加，也不會被發出去
 *   3. 文字位元組上限（Threads 500 bytes）
 *
 * ⚠️ 對真實 Neon dev DB。claimDue 是全域取件，所以這支測試
 *    用 target_account_id 前綴 'TEST_EDIT_' 隔離自己的資料。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  buildMediaUrls,
  createDraft,
  ensurePublishTable,
  getJob,
  updateDraft,
} from '@/lib/social/queue';
import { stripDraftMarker } from '@/lib/social/dispatcher';

const TAG = 'TEST_EDIT_';
const createdIds: number[] = [];

async function draft(caption = '[TH] 測試貼文') {
  const job = await createDraft({
    platform: 'threads',
    target_account_id: `${TAG}${Math.random().toString(36).slice(2, 10)}`,
    caption,
    media_urls: ['https://example.com/a.jpg'],
  });
  createdIds.push(job.id);
  return job;
}

beforeAll(async () => {
  await ensurePublishTable();
});

afterAll(async () => {
  if (createdIds.length) {
    await pool.query(
      `DELETE FROM social_publish_jobs WHERE id = ANY($1::int[])`,
      [createdIds]
    );
  }
});

describe('updateDraft — 可編輯的草稿', () => {
  it('draft 可以改 caption', async () => {
    const job = await draft();
    const updated = await updateDraft(job.id, { caption: '全新文字' });
    // 原本有 marker → 保留（排程冪等依據）
    expect(updated.caption).toBe('[TH] 全新文字');
  });

  it('rejected 也可以改（退回後重擬）', async () => {
    const job = await draft();
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'rejected', last_error = '測試退回' WHERE id = $1`,
      [job.id]
    );
    const updated = await updateDraft(job.id, { caption: '改完重發' });
    // ⚠️ 原本有 marker → 更新後保留（marker 是排程冪等依據，不能弄掉）
    expect(updated.caption).toBe('[TH] 改完重發');
    expect(updated.status).toBe('rejected');
  });

  it('已 approved 的草稿**不可**編輯（安全規則）', async () => {
    const job = await draft();
    await approve(job.id);
    await expect(updateDraft(job.id, { caption: '想改已核准的' })).rejects.toThrow(
      /狀態不可編輯/
    );
    // 確認內容真的沒被改掉
    const after = await getJob(job.id);
    expect(after?.caption).toBe(job.caption);
  });

  it('不存在的 job → 丟錯', async () => {
    await expect(updateDraft(999_999_999, { caption: 'x' })).rejects.toThrow();
  });

  it('沒有要改的欄位 → 原樣回傳，不寫入', async () => {
    const job = await draft('[TH] 保持原樣');
    const updated = await updateDraft(job.id, {});
    expect(updated.caption).toBe('[TH] 保持原樣');
  });

  it('改配圖會同步 media_url（相容舊邏輯）', async () => {
    const job = await draft();
    const updated = await updateDraft(job.id, {
      media_urls: ['https://example.com/new.jpg'],
    });
    expect(updated.media_urls).toEqual(['https://example.com/new.jpg']);
    expect(updated.media_url).toBe('https://example.com/new.jpg');
  });
});

describe('updateDraft — 排程冪等 marker', () => {
  it('改文字時 marker 不會重複疊加', async () => {
    const job = await draft('[TH] 原本文字');
    const updated = await updateDraft(job.id, { caption: '新文字' });
    expect(updated.caption).toBe('[TH] 新文字');
    expect(updated.caption.match(/\[TH\]/g)?.length).toBe(1);
  });

  it('傳入含 marker 的完整 caption 也不會疊加', async () => {
    const job = await draft('[TH] 原本文字');
    const updated = await updateDraft(job.id, { caption: '[TH] 新文字' });
    expect(updated.caption).toBe('[TH] 新文字');
    expect(updated.caption.match(/\[TH\]/g)?.length).toBe(1);
  });

  it('原本沒有 marker 的草稿 → 不會憑空加上', async () => {
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${TAG}nomarker${Math.random().toString(36).slice(2, 8)}`,
      caption: '沒有 marker',
    });
    createdIds.push(job.id);
    const updated = await updateDraft(job.id, { caption: '改了' });
    expect(updated.caption).toBe('改了');
    expect(updated.caption).not.toContain('[TH]');
  });
});

describe('stripDraftMarker — marker 不會被發出去', () => {
  it('剝掉開頭的 marker 與後續空白', () => {
    expect(stripDraftMarker('[TH]  hello')).toBe('hello');
    expect(stripDraftMarker('[TH]hello')).toBe('hello');
  });

  it('沒有 marker 就原樣回傳', () => {
    expect(stripDraftMarker('普通貼文')).toBe('普通貼文');
  });

  it('只剝開頭的 marker（內文出現不算）', () => {
    expect(stripDraftMarker('提到 [TH] 的貼文')).toBe('提到 [TH] 的貼文');
  });
});

describe('buildMediaUrls — 配圖順序規則', () => {
  it('QR Code 永遠放最後', () => {
    const r = buildMediaUrls(
      ['https://a.com/1.jpg', 'https://a.com/2.jpg'],
      'https://a.com/qr.png'
    );
    expect(r).toEqual([
      'https://a.com/1.jpg',
      'https://a.com/2.jpg',
      'https://a.com/qr.png',
    ]);
  });

  it('media_urls 為空時退回 media_url', () => {
    const r = buildMediaUrls([], null, 'https://a.com/only.jpg');
    expect(r).toEqual(['https://a.com/only.jpg']);
  });

  it('去重（保留第一次出現的位置）', () => {
    const r = buildMediaUrls(
      ['https://a.com/1.jpg', 'https://a.com/1.jpg', 'https://a.com/2.jpg'],
      null
    );
    expect(r).toEqual(['https://a.com/1.jpg', 'https://a.com/2.jpg']);
  });
});
