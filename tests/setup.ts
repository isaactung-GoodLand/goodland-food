/**
 * Vitest setup — 隔離測試資料庫
 *
 * ⭐ 為什麼不能直接讀 .env.local（2026-12-27 修正）
 * ----------------------------------------------
 * 舊版 setup.ts 直接 `config({ path: '.env.local' })`，
 * 而 .env.local 的 DATABASE_URL 指向**正式 Neon 庫**。
 * → 所有測試都寫進正式庫。
 *
 * 實測證據（2026-12-27）：
 *   執行 `npx vitest run tests/chat/` 一次
 *   → chat_handoffs 30 筆 → 33 筆、chat_sessions 60 筆 → 66 筆
 *   → 造成 secretary 的 LINE handoff cron 推了 3 則假通知給 Isaac
 *
 * 修正後：
 *   - 正式庫 `neondb` → Vercel runtime 用，測試**永遠不碰**
 *   - 測試庫 `gf_test` → 測試專用，結構由 tests/fixtures/test-db-schema.ts 定義
 *   - 硬防線：若解析出來的目標庫就是正式庫 → 直接 throw，測試不跑
 *
 * 環境變數覆寫順序（優先度由高到低）：
 *   1. TEST_DATABASE_URL（明確指定，最優先）
 *   2. DATABASE_URL（CI / 呼叫端已導向測試庫時沿用）
 *   3. .env.local 的 DATABASE_URL → **轉換成測試庫**（而非直接使用）
 */

import { config } from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { Client } from '@neondatabase/serverless';
import { TEST_SCHEMA_SQL, SEED_RESTAURANTS } from './fixtures/test-db-schema';

/** 正式庫名（出現這個名字就代表是正式庫，測試絕不能碰） */
const PROD_DB_NAME = 'neondb';
/** 測試庫名 */
const TEST_DB_NAME = 'gf_test';

const envLocal = path.resolve(__dirname, '../.env.local');
let prodDatabaseUrl = '';
if (fs.existsSync(envLocal)) {
  // dotenv 不覆蓋既有 env（已實測）→ 這裡只補 DATABASE_URL
  config({ path: envLocal });
  prodDatabaseUrl = process.env.DATABASE_URL || '';
}

/** 把 DATABASE_URL 的庫名換掉（保留 host/user/password/參數） */
function withDatabaseName(url: string, dbName: string): string {
  if (!url) return url;
  const [beforeQuery, query] = url.split('?', 2);
  const m = beforeQuery.match(/^(.*\/)([^/?]+)$/);
  if (!m) return url;
  const base = `${m[1]}${dbName}`;
  return query ? `${base}?${query}` : base;
}

/** 取出庫名 */
function databaseNameOf(url: string): string {
  const [beforeQuery] = url.split('?', 2);
  const m = beforeQuery.match(/^(.*\/)([^/?]+)$/);
  return m ? m[2] : '';
}

async function ensureDatabaseExists(adminUrl: string, dbName: string): Promise<void> {
  const admin = new Client({ connectionString: adminUrl, ssl: { rejectUnauthorized: false } });
  try {
    await admin.connect();
    const { rows } = await admin.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [dbName],
    );
    if (rows.length === 0) {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      console.log(`[test-db] 已建立測試庫 ${dbName}`);
    }
  } finally {
    await admin.end().catch(() => {});
  }
}

async function applySchemaAndSeed(testUrl: string): Promise<void> {
  const c = new Client({ connectionString: testUrl, ssl: { rejectUnauthorized: false } });
  try {
    await c.connect();
    await c.query(TEST_SCHEMA_SQL);

    // 種子資料（CRM 候選店家）——只在空時才插，避免重複
    const { rows } = await c.query(
      `SELECT count(*)::int AS n FROM restaurants WHERE name LIKE '測試%'`,
    );
    if (rows[0].n === 0) {
      for (const r of SEED_RESTAURANTS) {
        await c.query(
          `INSERT INTO restaurants
             (name, city, district, address, phone, facebook, instagram,
              rating, has_hongkong_milk_tea)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            r.name, r.city, r.district, r.address, r.phone,
            r.facebook, r.instagram, r.rating, r.has_hongkong_milk_tea,
          ],
        );
      }
      console.log(`[test-db] 已寫入 ${SEED_RESTAURANTS.length} 筆種子店家`);
    }
  } finally {
    await c.end().catch(() => {});
  }
}

/**
 * 解析測試要用的 DATABASE_URL。
 * 順序：TEST_DATABASE_URL → 已導向測試庫的 DATABASE_URL → 由正式庫轉換。
 */
async function resolveTestDatabaseUrl(): Promise<string> {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) return explicit;

  const current = process.env.DATABASE_URL || prodDatabaseUrl;
  if (!current) {
    throw new Error(
      '[test-db] 找不到 DATABASE_URL（.env.local 也沒有）→ 無法隔離測試 refusing to run',
    );
  }

  const currentDb = databaseNameOf(current);
  // 已經是測試庫 → 沿用（CI 常這樣設定）
  if (currentDb === TEST_DB_NAME) return current;

  // 否則從正式庫轉換出測試庫網址
  return withDatabaseName(current, TEST_DB_NAME);
}

async function main(): Promise<void> {
  const testUrl = await resolveTestDatabaseUrl();
  const testDb = databaseNameOf(testUrl);

  // ── 🔴 硬防線：解析出來的是正式庫 → 拒絕執行 ──────────────
  if (testDb === PROD_DB_NAME) {
    throw new Error(
      `[test-db] 🔴 拒絕執行：測試目標庫是正式庫「${PROD_DB_NAME}」。\n` +
        `請改用 TEST_DATABASE_URL 指向「${TEST_DB_NAME}」，或把 DATABASE_URL 導向測試庫。`,
    );
  }
  if (!/test/i.test(testDb)) {
    throw new Error(
      `[test-db] 🔴 拒絕執行：測試目標庫名「${testDb}」不含 test 字樣，` +
        `無法確認不是正式庫。`,
    );
  }

  // 用「連到 postgres 維護庫」的方式建庫（不能在目標庫裡建同名庫）
  const adminUrl = withDatabaseName(testUrl, 'postgres');
  await ensureDatabaseExists(adminUrl, testDb);
  await applySchemaAndSeed(testUrl);

  // 讓所有測試檔案用到測試庫
  process.env.DATABASE_URL = testUrl;
  process.env.TEST_DATABASE_URL = testUrl;
  console.log(`[test-db] ✅ 測試已隔離到資料庫「${testDb}」（正式庫 ${PROD_DB_NAME} 不受影響）`);
}

await main();
