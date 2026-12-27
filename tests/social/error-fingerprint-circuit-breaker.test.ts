/**
 * markFailed 錯誤指紋熔斷的測試
 *
 * 事故背景（2026-12-27）：
 *   #3969 / #3970（Threads 回覆鏈）的 attempts 累積到 118 / 116，
 *   每 15 分鐘重試一次，錯誤訊息完全相同（reply_to_id 串文失敗）。
 *   內容沒有發出去，但重試額度被無意義地消耗掉。
 *
 * 這些測試是純邏輯 + stub pool，不會真的發布任何貼文。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ⚠️ vi.mock 會被 hoist 到檔案最上方 → factory 裡不能引用
//    還沒初始化的 top-level 變數。必須用 vi.hoisted 一起提升。
const { queryMock, poolMock } = vi.hoisted(() => {
  const queryMock = vi.fn();
  return { queryMock, poolMock: { query: queryMock } };
});

vi.mock('@/lib/db', () => ({ pool: poolMock }));

import { markFailed, errorFingerprint, fingerprintHash } from '@/lib/social/queue';

afterEach(() => {
  vi.restoreAllMocks();
  queryMock.mockReset();
});

/**
 * 找出最後一次「真的改到 social_publish_jobs 狀態」的 query。
 *
 * ⚠️ ensurePublishTable() 會先跑十幾個建表 / ALTER query，
 *    所以不能假設「最後一次 call 就是目標 UPDATE」。
 *    改成掃描所有 call，找 SQL 含有狀態更新關鍵字的那一個。
 */
function findStatusUpdate() {
  const calls = queryMock.mock.calls;
  for (let i = calls.length - 1; i >= 0; i--) {
    const sql = String(calls[i][0]);
    if (
      sql.includes('UPDATE social_publish_jobs') &&
      (sql.includes("SET status = 'needs_review'") ||
        sql.includes('WHEN $3 AND attempts'))
    ) {
      return { sql, params: calls[i][1] as unknown[] };
    }
  }
  throw new Error('找不到狀態更新 query');
}

/**
 * 模擬這筆 job 的「上一個錯誤指紋 + 連續失敗次數」。
 *
 * prevFp = null 表示還沒有失敗過（第一次失敗）。
 */
function mockJobState(prevFp: string | null, prevCount: number) {
  queryMock.mockImplementation((sql: string) => {
    if (sql.includes('SELECT last_error_fingerprint')) {
      return Promise.resolve({
        rows: [{ last_error_fingerprint: prevFp, consecutive_failures: prevCount }],
      });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('errorFingerprint', () => {
  it('去掉時間戳 → 同一個錯誤的不同時間戳，指紋相同', () => {
    const a = errorFingerprint('發布失敗：2026-12-27T03:15:27 逾時');
    const b = errorFingerprint('發布失敗：2026-12-26T08:00:31 逾時');
    expect(a).toBe(b);
  });

  it('去掉數字 → 容器 id 不同，指紋相同', () => {
    const a = errorFingerprint('container=18195553699409458 建立失敗');
    const b = errorFingerprint('container=18102642515124861 建立失敗');
    expect(a).toBe(b);
  });

  it('不同錯誤 → 指紋不同', () => {
    const a = errorFingerprint('reply_to_id 串文失敗');
    const b = errorFingerprint('缺少 token（threads）');
    expect(a).not.toBe(b);
  });

  it('空白差異被正規化', () => {
    expect(errorFingerprint('  a   b  ')).toBe(errorFingerprint('a b'));
  });
});

const ERR = 'reply_to_id 串文失敗';

describe('markFailed 錯誤指紋熔斷', () => {
  beforeEach(() => {
    queryMock.mockResolvedValue({ rows: [] });
  });

  it('第一次失敗（沒有前次指紋）→ 走原本的邏輯，不熔斷', async () => {
    mockJobState(null, 0);
    await markFailed(1, 'reply_to_id 串文失敗', true);
    const up = findStatusUpdate();
    expect(up.sql).toContain("WHEN $3 AND attempts < COALESCE($4, max_attempts) THEN 'approved'");
  });

  it('同一個錯誤連續到門檻 → 熔斷成 needs_review（不再退回 approved）', async () => {
    // 前次指紋存在、連續次數 2 → 這次是第 3 次 → 熔斷
    mockJobState(fingerprintHash(ERR), 2);
    await markFailed(1, 'reply_to_id 串文失敗', true);
    const up = findStatusUpdate();
    expect(up.sql).toContain("status = 'needs_review'");
    expect(up.sql).not.toContain('WHEN $3 AND attempts');
    // 熔斷說明寫在參數裡
    expect(String(up.params[1])).toContain('熔斷');
    expect(String(up.params[1])).toContain('3 次');
  });

  it('同一個錯誤但連續次數還沒到門檻 → 不熔斷，仍可重試', async () => {
    mockJobState(fingerprintHash(ERR), 1);
    await markFailed(1, 'reply_to_id 串文失敗', true);
    const up = findStatusUpdate();
    expect(up.sql).toContain("WHEN $3 AND attempts < COALESCE($4, max_attempts) THEN 'approved'");
  });

  it('錯誤不同（指紋不同）→ 不熔斷，連續計數重新從 1 開始', async () => {
    mockJobState(fingerprintHash(ERR), 2);
    await markFailed(1, 'Token 已過期，請重新授權', true);
    const up = findStatusUpdate();
    expect(up.sql).toContain("WHEN $3 AND attempts < COALESCE($4, max_attempts) THEN 'approved'");
    // 記錄連續計數的 query 應該寫入 1
    const rec = queryMock.mock.calls.find((c) =>
      String(c[0]).includes('consecutive_failures = $2')
    );
    expect(rec?.[1]?.[1]).toBe(1);
  });

  it('不可重試的失敗 → 不查指紋、連續計數歸零', async () => {
    queryMock.mockResolvedValue({ rows: [] });
    await markFailed(1, '權限不足', false);
    // 完全沒查 last_error_fingerprint
    const queried = queryMock.mock.calls.filter((c) =>
      String(c[0]).includes('SELECT last_error_fingerprint')
    );
    expect(queried).toHaveLength(0);
    // 有把連續計數歸零
    const reset = queryMock.mock.calls.find((c) =>
      String(c[0]).includes('consecutive_failures = 0')
    );
    expect(reset).toBeTruthy();
  });

  it('連續次數剛好等於門檻 → 熔斷（>= 判定）', async () => {
    mockJobState(fingerprintHash(ERR), 2);
    await markFailed(1, 'reply_to_id 串文失敗', true);
    const up = findStatusUpdate();
    expect(up.sql).toContain("status = 'needs_review'");
    expect(String(up.params[1])).toContain('熔斷');
  });
});
