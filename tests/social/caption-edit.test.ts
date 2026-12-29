/**
 * ⭐ 2026-12-29：審核台「文字編輯」的共用程式碼測試
 *
 * 覆蓋三件事：
 *   1. caption 傳空字串 → 真的寫進 DB（不是被當成「沒改」而靜默跳過）
 *   2. marker 的保留／補回（原本有 [TH] → 仍有；原本沒有 → 仍沒有）
 *   3. 共用 helper：stripMarkerForDisplay() / countCaptionChars()
 *      （含數字、標點、emoji 的字元數規則）
 *
 * ⚠️ 對真實 Neon **測試庫**（gf_test）。tests/setup.ts 會把 DATABASE_URL
 *    從正式庫（neondb）換成 gf_test，並在解析到正式庫時直接 throw → 測試
 *    絕不會寫進正式庫。
 *
 * ⚠️ claimDue 是全域取件 → 這支測試用 target_account_id 前綴 'TEST_EDIT_'
 *    隔離自己的資料。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import {
  approve,
  createDraft,
  ensurePublishTable,
  getJob,
  updateDraft,
  validateForApproval,
} from '@/lib/social/queue';
import {
  countCaptionChars,
  stripDraftMarker,
  stripMarkerForDisplay,
} from '@/lib/social/caption';

const TAG = 'TEST_EDIT_';
const createdIds: number[] = [];

/**
 * 建立一則測試草稿。
 *
 * ⚠️ target_account_id 帶隨機字串 → 避開 createDraft 的「內容重複」保護
 *    （platform + target + 內容簽章相同就會擋）。
 */
async function draft(caption = '測試貼文', withMedia = true) {
  const job = await createDraft({
    platform: 'threads',
    target_account_id: `${TAG}${Math.random().toString(36).slice(2, 10)}`,
    caption,
    ...(withMedia ? { media_urls: ['https://example.com/a.jpg'] } : {}),
  });
  createdIds.push(job.id);
  return job;
}

/** 直接讀 DB 裡的 caption（不經過回傳物件 → 確認真的寫進去了）。 */
async function dbCaption(id: number): Promise<string> {
  const { rows } = await pool.query(
    `SELECT caption FROM social_publish_jobs WHERE id = $1`,
    [id]
  );
  return String(rows[0]?.caption ?? '');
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

// ─────────────────────────────────────────────────────────────
// 1. caption 傳空字串 → 真的寫成空字串
// ─────────────────────────────────────────────────────────────
describe('updateDraft —— caption 傳空字串（把貼文文字清空）', () => {
  it('空字串要真的寫進 DB（不能被當成「沒改」跳過）', async () => {
    const job = await draft('原本的文字');
    const updated = await updateDraft(job.id, { caption: '' });

    // 回傳值
    expect(updated.caption).toBe('');
    // ⚠️ 也要直接確認 DB 裡的值（回傳物件有可能只是「沒寫但看起來像」）
    expect(await dbCaption(job.id)).toBe('');
  });

  it('原本沒有 marker 的草稿 → 清空後 caption 真的是空字串', async () => {
    const job = await draft('沒有 marker 的文字');
    await updateDraft(job.id, { caption: '' });
    expect(await dbCaption(job.id)).toBe('');
  });

  it('原本有 marker → 清空後 marker 仍保留，但貼文文字是空的', async () => {
    const job = await draft('[TH] 原本的文字');
    await updateDraft(job.id, { caption: '' });

    const stored = await dbCaption(job.id);
    // marker 保留（排程冪等依據，不能弄掉）
    expect(stored.startsWith('[TH]')).toBe(true);
    // ⚠️ 但**實際會發出去的文字**必須是空的
    expect(stripDraftMarker(stored)).toBe('');
  });

  it('只有空白的 caption → 也真的寫進去（不會被 trim 掉或跳過）', async () => {
    const job = await draft('原本的文字');
    await updateDraft(job.id, { caption: '   ' });
    expect(await dbCaption(job.id)).toBe('   ');
  });

  it('caption 傳 null → 代表「不改」（不是清空）', async () => {
    const job = await draft('原本的文字');
    const updated = await updateDraft(job.id, { caption: null });
    expect(updated.caption).toBe('原本的文字');
    expect(await dbCaption(job.id)).toBe('原本的文字');
  });

  it('清空文字後 → 沒有媒體的草稿不能被核准（內容是空的）', async () => {
    // ⚠️ 沒有媒體 + 文字清空 → 沒有東西可發 → validateForApproval 必須擋
    const job = await draft('[TH] 原本的文字', false);
    await updateDraft(job.id, { caption: '' });

    const after = await getJob(job.id);
    expect(after).toBeTruthy();
    const check = validateForApproval(after!);
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('內容為空');
  });

  it('清空文字但有媒體 → 還是可以核准（IG 純文字不行但有圖可以）', async () => {
    const job = await draft('[TH] 原本的文字', true);
    await updateDraft(job.id, { caption: '' });
    const after = await getJob(job.id);
    const check = validateForApproval(after!);
    expect(check.ok).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// 2. marker 的保留／補回
// ─────────────────────────────────────────────────────────────
describe('updateDraft —— marker 的保留與補回', () => {
  it('原本有 [TH] → 更新後仍有 [TH]（且只出現一次）', async () => {
    const job = await draft('[TH] 原本文字');
    const updated = await updateDraft(job.id, { caption: '新文字' });
    expect(updated.caption).toBe('[TH] 新文字');
    expect(updated.caption.match(/\[TH\]/g)?.length).toBe(1);
  });

  it('原本沒有 [TH] → 更新後仍沒有（不會憑空加上）', async () => {
    const job = await draft('沒有 marker');
    const updated = await updateDraft(job.id, { caption: '改了' });
    expect(updated.caption).toBe('改了');
    expect(updated.caption).not.toContain('[TH]');
  });

  it('傳入含 marker 的完整 caption → 不會疊加成兩個', async () => {
    const job = await draft('[TH] 原本文字');
    const updated = await updateDraft(job.id, { caption: '[TH] 新文字' });
    expect(updated.caption).toBe('[TH] 新文字');
    expect(updated.caption.match(/\[TH\]/g)?.length).toBe(1);
  });

  it('rejected 的草稿清空文字 → 一樣寫得進去', async () => {
    const job = await draft('[TH] 原本文字');
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'rejected' WHERE id = $1`,
      [job.id]
    );
    const updated = await updateDraft(job.id, { caption: '' });
    expect(stripDraftMarker(updated.caption)).toBe('');
    expect(await dbCaption(job.id)).toContain('[TH]');
  });

  it('已 approved 的草稿仍然不可編輯（安全規則沒有被放寬）', async () => {
    const job = await draft('[TH] 原本文字');
    await approve(job.id);
    await expect(updateDraft(job.id, { caption: '' })).rejects.toThrow(
      /狀態不可編輯/
    );
  });
});

// ─────────────────────────────────────────────────────────────
// 3. 共用 helper
// ─────────────────────────────────────────────────────────────
describe('stripMarkerForDisplay —— 顯示用剝掉內部 marker', () => {
  it('剝掉開頭的 marker 與其後空白', () => {
    expect(stripMarkerForDisplay('[TH]  hello')).toBe('hello');
    expect(stripMarkerForDisplay('[TH]hello')).toBe('hello');
    expect(stripMarkerForDisplay('[TH]   hello')).toBe('hello');
  });

  it('沒有 marker 就原樣回傳', () => {
    expect(stripMarkerForDisplay('普通貼文')).toBe('普通貼文');
  });

  it('只剝開頭的 marker（內文出現不算）', () => {
    expect(stripMarkerForDisplay('提到 [TH] 的貼文')).toBe('提到 [TH] 的貼文');
  });

  it('空字串 / null / undefined → 回傳空字串（不是 undefined）', () => {
    expect(stripMarkerForDisplay('')).toBe('');
    expect(stripMarkerForDisplay(null)).toBe('');
    expect(stripMarkerForDisplay(undefined)).toBe('');
  });

  it('只有 marker 沒有文字 → 回傳空字串', () => {
    expect(stripMarkerForDisplay('[TH]')).toBe('');
    expect(stripMarkerForDisplay('[TH]   ')).toBe('');
  });

  it('與 queue 的 stripDraftMarker 行為一致（單一事實來源）', () => {
    const cases = ['[TH] 內容', '內容', '', '[TH]', '[TH]  ', '提到 [TH]'];
    for (const c of cases) {
      expect(stripMarkerForDisplay(c)).toBe(stripDraftMarker(c));
    }
  });
});

describe('countCaptionChars —— 實際會發出去的字元數（code points）', () => {
  it('先剝 marker 再算（marker 不算進去）', () => {
    expect(countCaptionChars('[TH] 茶')).toBe(1);
    expect(countCaptionChars('茶')).toBe(1);
    expect(countCaptionChars('[TH]')).toBe(0);
  });

  it('中文 1 字 = 1 字元（不是 3 bytes）', () => {
    expect(countCaptionChars('茶')).toBe(1);
    expect(countCaptionChars('茶'.repeat(500))).toBe(500);
    expect(countCaptionChars('茶'.repeat(501))).toBe(501);
  });

  it('數字與標點各算 1 字元', () => {
    expect(countCaptionChars('123')).toBe(3);
    expect(countCaptionChars('！？（）')).toBe(4);
    expect(countCaptionChars('a,b.c')).toBe(5);
  });

  it('空白也算字元（顯示的字數要跟實際貼文一致）', () => {
    expect(countCaptionChars('  ')).toBe(2);
    expect(countCaptionChars('a b')).toBe(3);
  });

  it('單 code point emoji = 1 字元', () => {
    expect(countCaptionChars('😀')).toBe(1);
    expect(countCaptionChars('😀'.repeat(500))).toBe(500);
  });

  it('國旗算 2 個 code point（regional indicator 不合併）', () => {
    expect(countCaptionChars('🇹🇼')).toBe(2);
    expect(countCaptionChars('🇹🇼'.repeat(250))).toBe(500);
    expect(countCaptionChars('🇹🇼'.repeat(251))).toBe(502);
  });

  it('ZWJ 序列不合併成 1 個 grapheme', () => {
    // 👨‍👩‍👧 = 3 人 + 2 ZWJ = 5 code points
    expect(countCaptionChars('👨‍👩‍👧')).toBe(5);
  });

  it('變色 selector 算 2 字元', () => {
    // ❤️ = U+2764 + U+FE0F
    expect(countCaptionChars('❤️')).toBe(2);
  });

  it('keycap 算 3 字元', () => {
    // 1️⃣ = 1 + FE0F + 20E3
    expect(countCaptionChars('1️⃣')).toBe(3);
  });

  it('空字串 / null / undefined = 0', () => {
    expect(countCaptionChars('')).toBe(0);
    expect(countCaptionChars(null)).toBe(0);
    expect(countCaptionChars(undefined)).toBe(0);
  });

  it('⚠️ 與前端 page.tsx 的 charLen() 規則一致（Array.from，不是 bytes）', () => {
    // 前端實作：function charLen(s) { return Array.from(s).length; }
    const samples = ['茶', '😀', '🇹🇼', '❤️', '👨‍👩‍👧', '1️⃣', 'a b', '123'];
    for (const s of samples) {
      const frontend = Array.from(s).length;
      expect(countCaptionChars(s)).toBe(frontend);
    }
  });
});
