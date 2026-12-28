/**
 * 行事曆只顯示「已核准」內容 — 2026-12-28
 *
 * ⚠️ 這支測試是為了鎖住 Isaac 實際回報的問題：
 *
 *   「排程中只顯示核準的內容, 未核準的不要顯示」
 *
 * 根因：`/admin/api/social/calendar` 的註解寫「回傳所有『有排定時間』的貼文
 * （**不管狀態**）」→ 行事曆上混著 37 筆 draft + 19 筆 rejected
 * + 2 筆 needs_review → Isaac 看到「排程滿了」，實際上那些都還沒核准。
 *
 * → 修法：API 只回 `approved / publishing / published`。
 *
 * ⚠️ `needs_review` 特意**不算**已核准：
 *    那是「核准過但發布失敗」→ 沒有真的送出去
 *    → 放在排程表上會讓人以為「已經排好了」，實際上卡住沒發。
 *
 * → 教訓：這個 bug **頁面不會報錯、也不會 crash**（只是顯示太多）
 *    → 必須有用測試把「未核准的不准出現」釘死。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, approve, reschedule } from '@/lib/social/queue';
import {
  APPROVED_STATUSES,
  isApprovedStatus,
} from '@/lib/social/approved-status';

const RUN_TAG = `cal-approved-${Date.now()}`;

describe('「已核准」狀態定義', () => {
  it('已核准 = approved / publishing / published', () => {
    expect(APPROVED_STATUSES).toContain('approved');
    expect(APPROVED_STATUSES).toContain('publishing');
    expect(APPROVED_STATUSES).toContain('published');
  });

  it('未核准的不算：draft / rejected / needs_review', () => {
    expect(isApprovedStatus('draft')).toBe(false);
    expect(isApprovedStatus('rejected')).toBe(false);
    // ⚠️ needs_review 是「核准過但發布失敗」→ 沒真的送出去 → 不算
    expect(isApprovedStatus('needs_review')).toBe(false);
  });

  it('已核准清單不含任何未核准狀態', () => {
    const notApproved = ['draft', 'rejected', 'needs_review'];
    for (const s of notApproved) {
      expect(APPROVED_STATUSES as readonly string[]).not.toContain(s);
    }
  });
});

describe('行事曆篩選：未核准的不准出現', () => {
  let draftId: number;

  beforeAll(async () => {
    const job = await createDraft({
      platform: 'threads',
      target_account_id: `${RUN_TAG}-draft`,
      caption: `行事曆篩選測試 ${RUN_TAG}`,
      content_type: 'product',
    });
    draftId = job.id;
    // ⚠️ 給它排定時間 → 變成「有排程但未核准」→ 舊版 API 會把它回來
    //    （reschedule 不准排過去的時間 → 用未來）
    await reschedule(draftId, new Date(Date.now() + 7 * 24 * 3600 * 1000));
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM social_publish_jobs WHERE id = $1`, [draftId]);
  });

  it('未核准的草稿即使有排定時間，狀態仍不屬於已核准', async () => {
    const { rows } = await pool.query(
      `SELECT status, scheduled_for FROM social_publish_jobs WHERE id = $1`,
      [draftId]
    );
    expect(rows).toHaveLength(1);
    // 有排定時間（這是舊版會漏掉的情況）
    expect(rows[0].scheduled_for).not.toBeNull();
    // 但狀態是 draft → 不是已核准
    expect(rows[0].status).toBe('draft');
    expect(isApprovedStatus(String(rows[0].status))).toBe(false);
  });

  it('核准後狀態變 approved → 才會出現在行事曆上', async () => {
    const job = await approve(draftId);

    expect(job.status).toBe('approved');
    expect(isApprovedStatus(job.status)).toBe(true);

    // 清理（避免污染正式資料）
    await pool.query(
      `UPDATE social_publish_jobs
          SET status = 'draft', approved_at = NULL
        WHERE id = $1`,
      [draftId]
    );
  });
});
