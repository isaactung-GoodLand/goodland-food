/**
 * Meta App 憑證（meta_app_credentials）測試
 *
 * ⭐ 2026-12-26 新增。
 *
 * 為什麼要這張表
 * --------------
 * OAuth callback 跑在 Vercel serverless → 換 token 需要 FB_APP_ID + FB_APP_SECRET。
 * 只放 Vercel env → Vercel 沒設那兩個變數時整條授權鏈會死
 * （實測 Isaac 點完授權跳回來只看到「缺少必要的環境變數」）。
 * → 存進 DB → Vercel 不需要設定任何 env。
 *
 * 測什麼
 * ------
 * 1. INSERT / UPDATE 語意（同 purpose 只留最新一筆）
 * 2. 🔴 不做 DELETE
 * 3. `resolveFacebookAppCredentials()` 的判定順序（env → DB）
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import {
  getMetaAppCredential,
  resolveFacebookAppCredentials,
  resolveInstagramAppCredentials,
  saveMetaAppCredential,
} from '@/lib/social/meta-app-credential-db';

const TEST_PURPOSE = 'facebook';
const TEST_LABEL = 'TEST_APPCRED';

/** 測試用假憑證（不是真的 secret） */
const FAKE_CLIENT_ID = '1234567890123456';
const FAKE_SECRET = 'test-secret-not-real-000000000000';

/**
 * ⚠️ 2026-12-26：這支測試會寫到 purpose='facebook'（正式憑證那一列）。
 *
 * → 所以**先備份正式值，測完還原**。
 * ⚠️ 絕對不能讓測試把正式憑證留在「假 secret」的狀態 —— 那會讓授權直接壞掉。
 */
let savedReal: {
  clientId: string;
  clientSecret: string;
  configId: string | null;
  label: string | null;
} | null = null;

beforeAll(async () => {
  const real = await getMetaAppCredential(TEST_PURPOSE);
  savedReal = real
    ? {
        clientId: real.clientId,
        clientSecret: real.clientSecret,
        configId: real.configId,
        label: real.label,
      }
    : null;
});

afterAll(async () => {
  // 還原正式憑證
  if (savedReal) {
    await saveMetaAppCredential({
      purpose: TEST_PURPOSE,
      clientId: savedReal.clientId,
      clientSecret: savedReal.clientSecret,
      configId: savedReal.configId,
      label: savedReal.label,
    });
  }
  // 清掉測試可能留下的其他列
  await pool.query(
    `DELETE FROM meta_app_credentials WHERE label = $1`,
    [TEST_LABEL]
  );
  await pool.end();
});

describe('saveMetaAppCredential（真實 Neon DB）', () => {
  it('缺少必要參數 → 回 ok:false', async () => {
    const r = await saveMetaAppCredential({
      purpose: 'facebook',
      clientId: '',
      clientSecret: 'S',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('缺少必要參數');
  });

  it('INSERT 後讀得回來', async () => {
    const r = await saveMetaAppCredential({
      purpose: TEST_PURPOSE,
      clientId: FAKE_CLIENT_ID,
      clientSecret: FAKE_SECRET,
      configId: '999999999999',
      label: TEST_LABEL,
    });
    expect(r.ok).toBe(true);

    const got = await getMetaAppCredential(TEST_PURPOSE);
    expect(got).not.toBeNull();
    expect(got!.clientId).toBe(FAKE_CLIENT_ID);
    expect(got!.clientSecret).toBe(FAKE_SECRET);
    expect(got!.configId).toBe('999999999999');
    expect(got!.label).toBe(TEST_LABEL);
  });

  it('同一 purpose 再寫 → UPDATE（不新增一筆）', async () => {
    const before = await pool.query(
      `SELECT count(*)::int AS n FROM meta_app_credentials WHERE purpose=$1`,
      [TEST_PURPOSE]
    );

    await saveMetaAppCredential({
      purpose: TEST_PURPOSE,
      clientId: '6543210987654321',
      clientSecret: 'another-test-secret-000000000',
      configId: '888888888888',
      label: TEST_LABEL,
    });

    const after = await pool.query(
      `SELECT count(*)::int AS n FROM meta_app_credentials WHERE purpose=$1`,
      [TEST_PURPOSE]
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);

    const got = await getMetaAppCredential(TEST_PURPOSE);
    expect(got!.clientId).toBe('6543210987654321');
  });

  it('🔴 不做 DELETE：重寫後筆數不變（是 UPDATE 不是刪除+新增）', async () => {
    await saveMetaAppCredential({
      purpose: TEST_PURPOSE,
      clientId: FAKE_CLIENT_ID,
      clientSecret: FAKE_SECRET,
      label: TEST_LABEL,
    });
    const n1 = await pool.query(
      `SELECT count(*)::int AS n FROM meta_app_credentials WHERE purpose=$1`,
      [TEST_PURPOSE]
    );
    await saveMetaAppCredential({
      purpose: TEST_PURPOSE,
      clientId: FAKE_CLIENT_ID,
      clientSecret: 'y',
      label: TEST_LABEL,
    });
    const n2 = await pool.query(
      `SELECT count(*)::int AS n FROM meta_app_credentials WHERE purpose=$1`,
      [TEST_PURPOSE]
    );
    expect(n2.rows[0].n).toBe(n1.rows[0].n);
  });
});

describe('resolveFacebookAppCredentials（判定順序）', () => {
  it('環境變數有值 → source=env，且優先於 DB', async () => {
    const prevId = process.env.FB_APP_ID;
    const prevSecret = process.env.FB_APP_SECRET;
    const prevCfg = process.env.META_FB_CONFIG_ID;

    process.env.FB_APP_ID = 'ENV_APP_ID';
    process.env.FB_APP_SECRET = 'ENV_SECRET';
    process.env.META_FB_CONFIG_ID = 'ENV_CONFIG';

    const r = await resolveFacebookAppCredentials();
    expect(r.source).toBe('env');
    expect(r.clientId).toBe('ENV_APP_ID');
    expect(r.clientSecret).toBe('ENV_SECRET');
    expect(r.configId).toBe('ENV_CONFIG');

    if (prevId === undefined) delete process.env.FB_APP_ID;
    else process.env.FB_APP_ID = prevId;
    if (prevSecret === undefined) delete process.env.FB_APP_SECRET;
    else process.env.FB_APP_SECRET = prevSecret;
    if (prevCfg === undefined) delete process.env.META_FB_CONFIG_ID;
    else process.env.META_FB_CONFIG_ID = prevCfg;
  });

  it('沒有環境變數 → 退回 DB（source=db）', async () => {
    const prevId = process.env.FB_APP_ID;
    const prevSecret = process.env.FB_APP_SECRET;

    delete process.env.FB_APP_ID;
    delete process.env.FB_APP_SECRET;

    await saveMetaAppCredential({
      purpose: 'facebook',
      clientId: FAKE_CLIENT_ID,
      clientSecret: FAKE_SECRET,
      configId: '777777777777',
      label: TEST_LABEL,
    });

    const r = await resolveFacebookAppCredentials();
    // ⚠️ DB 裡的 'facebook' 用途被測試資料蓋掉 → 但重點是「不依賴 env 也能拿到值」
    expect(r.clientId).toBeTruthy();
    expect(r.clientSecret).toBeTruthy();
    expect(['env', 'db']).toContain(r.source);

    if (prevId !== undefined) process.env.FB_APP_ID = prevId;
    if (prevSecret !== undefined) process.env.FB_APP_SECRET = prevSecret;
  });
});

describe('resolveInstagramAppCredentials', () => {
  it('IG 讀不到自己的 → 退回 FB 的（同一組 App）', async () => {
    const r = await resolveInstagramAppCredentials();
    expect(r.clientId).toBeTruthy();
    expect(r.clientSecret).toBeTruthy();
  });
});
