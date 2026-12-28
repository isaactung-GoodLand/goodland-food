/**
 * 測試用資料庫 fixture（DDL + 最小 seed）
 *
 * ⭐ 為什麼要這份檔案
 * ------------------
 * 2026-12-27 實測發現：vitest 的 `tests/setup.ts` 直接讀 `.env.local` 的
 * `DATABASE_URL` → **測試寫進正式 Neon 資料庫**。
 * 實測證據：跑一次 `npx vitest run tests/chat/` → `chat_handoffs` 由 30 筆變 33 筆。
 *
 * → 所以測試必須有一個「自己的資料庫」。
 *   - 正式庫：`neondb`（Vercel runtime 用，絕不碰）
 *   - 測試庫：`gf_test`（本檔 DDL 建立的空庫）
 *
 * 為什麼不用 `pg_dump --schema-only`？
 *   - 會把 `neon_auth` schema 一併帶進來（App 根本沒用到）
 *   - DDL 會隨正式庫演進而漂移 → 測試環境跟正式環境不一致，問題被藏起來
 *   - 本檔是「測試真正需要的最小集合」→ 明確、可 review、版本控管
 *
 * ⚠️ 本檔只建立「結構」與「測試必要的最小種子資料」。
 *    一律 INSERT/UPDATE，不 DELETE。
 */

/** 測試用的最小 CRM 種子（e2e 測試需要「有候選店家」） */
export const SEED_RESTAURANTS = [
  {
    name: '[總店] 測試港式茶餐廳',
    city: '台北市',
    district: '中正區',
    address: '測試地址 1 號',
    phone: '02-0000-0001',
    facebook: 'https://facebook.com/test.tea.house',
    instagram: 'https://instagram.com/test.tea.house',
    rating: 4.8,
    has_hongkong_milk_tea: true,
  },
  {
    name: '測試紅茶專賣店',
    city: '台中市',
    district: '西區',
    address: '測試地址 2 號',
    phone: '04-0000-0002',
    facebook: 'https://facebook.com/test.tea.shop',
    instagram: null,
    rating: 4.5,
    has_hongkong_milk_tea: true,
  },
  {
    name: '測試早午餐店',
    city: '新竹市',
    district: '東區',
    address: '測試地址 3 號',
    phone: '03-0000-0003',
    facebook: 'https://facebook.com/test.brunch',
    instagram: 'https://instagram.com/test.brunch',
    rating: 4.2,
    has_hongkong_milk_tea: true,
  },
];

/** 測試用最小 DDL（對應正式庫結構，但只留測試會碰的表/欄位） */
export const TEST_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS restaurants (
  id                SERIAL PRIMARY KEY,
  name              TEXT NOT NULL,
  city              TEXT,
  district          TEXT,
  address           TEXT,
  phone             TEXT,
  facebook          TEXT,
  instagram         TEXT,
  line              TEXT,
  rating            REAL,
  gmaps_url         TEXT,
  has_hongkong_milk_tea BOOLEAN DEFAULT false,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW(),
  disabled_at       TIMESTAMPTZ,
  disabled_reason   TEXT,
  disabled_by       TEXT,
  restored_at       TIMESTAMPTZ,
  priority          SMALLINT,
  verified_status   VARCHAR(20) DEFAULT 'unverified',
  duplicate_of      INTEGER,
  place_id          TEXT,
  maps_cid          TEXT,
  CONSTRAINT restaurants_priority_check
    CHECK (priority IS NULL OR (priority >= 1 AND priority <= 5)),
  CONSTRAINT restaurants_verified_status_check
    CHECK (verified_status IS NULL
           OR verified_status IN ('verified', 'unverified', 'duplicate'))
);

CREATE TABLE IF NOT EXISTS contact_logs (
  id                SERIAL PRIMARY KEY,
  restaurant_id     INTEGER,
  contact_date      TIMESTAMPTZ DEFAULT NOW(),
  contact_type      TEXT,
  notes             TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  status            VARCHAR(50) DEFAULT 'contacted',
  CONSTRAINT chk_contact_logs_status CHECK (
    status IS NULL OR status IN ('pending', 'contacted', 'rejected',
                                 'converted', 'suspended')),
  CONSTRAINT contact_logs_contact_type_check CHECK (
    contact_type IS NULL
    OR contact_type IN ('phone', 'facebook', 'instagram', 'line',
                        'walkin', 'other'))
);

CREATE TABLE IF NOT EXISTS social_credentials (
  id                SERIAL PRIMARY KEY,
  platform          TEXT NOT NULL,
  purpose           TEXT NOT NULL DEFAULT 'publish',
  account_id        TEXT NOT NULL,
  account_name      TEXT,
  access_token      TEXT NOT NULL,
  expires_at        TIMESTAMPTZ,
  scopes            TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_credentials_unique
  ON social_credentials (platform, purpose, account_id);

CREATE TABLE IF NOT EXISTS meta_app_credentials (
  id                SERIAL PRIMARY KEY,
  purpose           TEXT NOT NULL,
  client_id         TEXT NOT NULL,
  client_secret     TEXT NOT NULL,
  config_id         TEXT,
  label             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_app_credentials_purpose
  ON meta_app_credentials (purpose);
`;
