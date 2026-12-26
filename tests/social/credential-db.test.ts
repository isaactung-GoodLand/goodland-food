/**
 * DB 憑證儲存（social_credentials）測試
 *
 * ⭐ 2026-12-26 新增。
 *
 * 測什麼
 * ------
 * 1. `isCredentialValid` 的到期判定（含 Meta 的 expires_at=0 → 永不過期）
 * 2. 真實 Neon DB 的 INSERT / UPDATE 語意（同 platform+purpose+account 只留最新一筆）
 * 3. 🔴 不做 DELETE —— 重新寫入是 UPDATE，不是刪除
 *
 * 為什麼要在真實 DB 測
 * ------------------
 * 這支模組唯一的重點就是 SQL 語意對不對
 * （ON CONFLICT DO UPDATE、unique index 是否生效）。
 * 用 mock 測不出 SQL 寫錯 → 必須打真實 Neon dev DB。
 */

import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  getSocialCredential,
  isCredentialValid,
  saveSocialCredential,
} from '@/lib/social/credential-db';

const TEST_PREFIX = 'TESTCRED';

afterAll(async () => {
  // 清理測試資料（只刪本檔案建立的，帶 TEST_PREFIX 前綴）
  await pool.query(
    `DELETE FROM social_credentials WHERE account_id LIKE $1`,
    [`${TEST_PREFIX}%`]
  );
  await pool.end();
});

describe('isCredentialValid（到期判定）', () => {
  it('null 憑證 → 無效', () => {
    expect(isCredentialValid(null)).toBe(false);
  });

  it('expiresAt = null（Meta 的 expires_at=0）→ 永不過期', () => {
    const cred = {
      platform: 'facebook' as const,
      purpose: 'publish' as const,
      accountId: 'X',
      accountName: null,
      accessToken: 'T',
      expiresAt: null,
      scopes: null,
      updatedAt: new Date(),
    };
    expect(isCredentialValid(cred)).toBe(true);
  });

  it('未到期 → 有效', () => {
    const now = new Date('2026-12-26T00:00:00Z');
    const cred = {
      platform: 'facebook' as const,
      purpose: 'publish' as const,
      accountId: 'X',
      accountName: null,
      accessToken: 'T',
      expiresAt: new Date('2026-12-27T00:00:00Z'),
      scopes: null,
      updatedAt: now,
    };
    expect(isCredentialValid(cred, now)).toBe(true);
  });

  it('已過期 → 無效', () => {
    const now = new Date('2026-12-26T00:00:00Z');
    const cred = {
      platform: 'facebook' as const,
      purpose: 'publish' as const,
      accountId: 'X',
      accountName: null,
      accessToken: 'T',
      expiresAt: new Date('2026-12-25T00:00:00Z'),
      scopes: null,
      updatedAt: now,
    };
    expect(isCredentialValid(cred, now)).toBe(false);
  });
});

describe('saveSocialCredential（真實 Neon DB）', () => {
  it('缺少必要參數 → 回 ok:false，不寫入', async () => {
    const r = await saveSocialCredential({
      platform: 'facebook',
      accountId: '',
      accessToken: 'T',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('缺少必要參數');
  });

  it('INSERT 後讀得回來', async () => {
    const accountId = `${TEST_PREFIX}_insert`;
    const r = await saveSocialCredential({
      platform: 'facebook',
      purpose: 'publish',
      accountId,
      accountName: '測試粉專',
      accessToken: 'TOKEN_A',
      scopes: ['pages_manage_posts', 'pages_show_list'],
    });
    expect(r.ok).toBe(true);

    const got = await getSocialCredential('facebook', 'publish', accountId);
    expect(got).not.toBeNull();
    expect(got!.accountId).toBe(accountId);
    expect(got!.accountName).toBe('測試粉專');
    expect(got!.accessToken).toBe('TOKEN_A');
    expect(got!.scopes).toEqual(['pages_manage_posts', 'pages_show_list']);
    // 沒給 expiresAt → null = 永不過期
    expect(got!.expiresAt).toBeNull();
  });

  it('同一 platform+purpose+account 再寫 → UPDATE（不新增一筆、也不刪）', async () => {
    const accountId = `${TEST_PREFIX}_update`;

    await saveSocialCredential({
      platform: 'facebook',
      purpose: 'publish',
      accountId,
      accountName: '舊名稱',
      accessToken: 'TOKEN_OLD',
    });

    await saveSocialCredential({
      platform: 'facebook',
      purpose: 'publish',
      accountId,
      accountName: '新名稱',
      accessToken: 'TOKEN_NEW',
    });

    // 只有一筆（unique index 生效 → 是 UPDATE 不是 INSERT）
    const cnt = await pool.query(
      `SELECT count(*)::int AS n FROM social_credentials
        WHERE platform='facebook' AND purpose='publish' AND account_id=$1`,
      [accountId]
    );
    expect(cnt.rows[0].n).toBe(1);

    const got = await getSocialCredential('facebook', 'publish', accountId);
    expect(got!.accessToken).toBe('TOKEN_NEW');
    expect(got!.accountName).toBe('新名稱');
  });

  it('🔴 不做 DELETE：重寫後原本那筆仍在（只是被更新）', async () => {
    const accountId = `${TEST_PREFIX}_nodelete`;
    await saveSocialCredential({
      platform: 'threads',
      purpose: 'publish',
      accountId,
      accessToken: 'TOKEN_X',
    });

    const before = await pool.query(
      `SELECT count(*)::int AS n FROM social_credentials WHERE account_id=$1`,
      [accountId]
    );
    await saveSocialCredential({
      platform: 'threads',
      purpose: 'publish',
      accountId,
      accessToken: 'TOKEN_Y',
    });
    const after = await pool.query(
      `SELECT count(*)::int AS n FROM social_credentials WHERE account_id=$1`,
      [accountId]
    );

    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect(after.rows[0].n).toBe(1);
  });

  it('不同 platform 可以共存同一個 account id 字串', async () => {
    const accountId = `${TEST_PREFIX}_shared`;
    await saveSocialCredential({
      platform: 'facebook',
      purpose: 'publish',
      accountId,
      accessToken: 'FB_TOKEN',
    });
    await saveSocialCredential({
      platform: 'instagram',
      purpose: 'publish',
      accountId,
      accessToken: 'IG_TOKEN',
    });

    const fb = await getSocialCredential('facebook', 'publish', accountId);
    const ig = await getSocialCredential('instagram', 'publish', accountId);
    expect(fb!.accessToken).toBe('FB_TOKEN');
    expect(ig!.accessToken).toBe('IG_TOKEN');
  });

  it('purpose 不同也分開存', async () => {
    const accountId = `${TEST_PREFIX}_purpose`;
    await saveSocialCredential({
      platform: 'facebook',
      purpose: 'publish',
      accountId,
      accessToken: 'PUB',
    });
    await saveSocialCredential({
      platform: 'facebook',
      purpose: 'read',
      accountId,
      accessToken: 'READ',
    });

    const pub = await getSocialCredential('facebook', 'publish', accountId);
    const read = await getSocialCredential('facebook', 'read', accountId);
    expect(pub!.accessToken).toBe('PUB');
    expect(read!.accessToken).toBe('READ');
  });
});
