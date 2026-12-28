/**
 * ⭐ 2026-12-28：實測「群組媒體更新 API」的完整資料流（對測試庫）。
 *
 * 覆蓋 Isaac 回報的實際症狀：
 *   「貼文沒法加圖片/影片」
 *
 * 這支測試刻意用**真實 DB**（gf_test 隔離庫）跑完整條路徑：
 *   建草稿 → 群組 PATCH 媒體 → 讀回來 → 解析實際會發的媒體
 *
 * ⚠️ 不碰正式庫（tests/setup.ts 會把 DATABASE_URL 換成 gf_test）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, updateGroupMedia, updateDraft } from '@/lib/social/queue';
import { resolveJobMedia } from '@/lib/social/job-media';

const GROUP_ID = 'test-group-media-20261228';

/**
 * 每次執行 unique 的 tag。
 *
 * ⚠️ createDraft 有「內容重複」保護（platform + target_account_id + 內容簽章）
 *    → target_account_id 固定會讓第二次跑測試直接拋 DuplicateContentError。
 *    → 用 target_account_id 帶 RUN_TAG 避開。
 */
const RUN_TAG = Math.random().toString(36).slice(2, 10);

const IMG = 'https://goodland-food.vercel.app/api/social/media/10';
const IMG2 = 'https://goodland-food.vercel.app/api/social/media/9';
const QR = 'https://goodland-food.vercel.app/threads/qr_shopee.png';

/**
 * 🔴 影片素材網址**沒有副檔名**（`/api/social/media/<id>`）
 *    → resolveJobMedia 必須查 DB 的 mime_type 才知道它是影片。
 *    → 所以這支測試必須在測試庫真的塞一筆 video/mp4 素材。
 */
let VIDEO = '';

/** 在測試庫塞一筆 mp4 素材 → 回傳它的公開網址 */
async function seedVideoAsset(): Promise<string> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS social_media_assets (
       id          SERIAL      PRIMARY KEY,
       filename    TEXT        NOT NULL,
       mime_type   TEXT        NOT NULL,
       size_bytes  INTEGER     NOT NULL DEFAULT 0,
       data        BYTEA       NOT NULL,
       created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`
  );
  // 真實 mp4 的 ftyp box（magic number 必須對 → saveMediaAsset 才會收）
  const mp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom', 'ascii'),
    Buffer.alloc(16, 0),
  ]);
  const { rows } = await pool.query(
    `INSERT INTO social_media_assets (filename, mime_type, size_bytes, data)
     VALUES ('test-clip.mp4', 'video/mp4', $1, $2)
     RETURNING id`,
    [mp4.length, mp4]
  );
  return `https://goodland-food.vercel.app/api/social/media/${rows[0].id}`;
}

async function cleanup() {
  await pool.query(
    `DELETE FROM social_publish_jobs WHERE content_group_id = $1`,
    [GROUP_ID]
  );
}

/**
 * 建立三平台的群組草稿（同一個 content_group_id）。
 *
 * ⚠️ 兩個 describe 都用這支 → 各自的 beforeAll 呼叫它 → 互不干擾。
 */
async function seedGroupDrafts(): Promise<number[]> {
  const ids: number[] = [];
  for (const platform of ['threads', 'facebook', 'instagram'] as const) {
    const job = await createDraft({
      platform,
      target_account_id: `${GROUP_ID}-${RUN_TAG}-${platform}`,
      caption: '[TH] 測試群組媒體更新',
      media_urls: [],
      qr_code_url: null,
    });
    ids.push(job.id);
    await pool.query(
      `UPDATE social_publish_jobs SET content_group_id = $1 WHERE id = $2`,
      [GROUP_ID, job.id]
    );
  }
  return ids;
}

describe('群組媒體更新（Bug A：群組卡片沒有媒體編輯 UI）', () => {
  beforeAll(async () => {
    await cleanup();
    VIDEO = await seedVideoAsset();
    await seedGroupDrafts();
  });

  afterAll(async () => {
    await cleanup();
  });

  it('建三平台群組草稿 → 群組更新媒體 → 三個平台都拿到配圖 + QR', async () => {
    // 三平台各建一筆草稿（同一個群組）
    const { rows: before } = await pool.query(
      `SELECT id FROM social_publish_jobs WHERE content_group_id = $1`,
      [GROUP_ID]
    );
    expect(before).toHaveLength(3);

    // ⭐ 群組級媒體更新（就是審核台「儲存群組媒體」按鈕會呼叫的）
    const result = await updateGroupMedia(GROUP_ID, {
      media_urls: [IMG, IMG2],
      qr_code_url: QR,
    });

    expect(result.updated).toBe(3);
    expect(result.skipped).toBe(0);
    expect(result.results.every((r) => r.ok)).toBe(true);

    // 三個平台的媒體都一樣
    const { rows } = await pool.query(
      `SELECT id, platform, media_urls, qr_code_url
         FROM social_publish_jobs
        WHERE content_group_id = $1 ORDER BY platform`,
      [GROUP_ID]
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.media_urls).toEqual([IMG, IMG2]);
      expect(row.qr_code_url).toBe(QR);
    }
  });

  it('實際會發出去的媒體含 QR 在最後一張（Bug C）', async () => {
    const { rows } = await pool.query(
      `SELECT media_urls, qr_code_url, media_url
         FROM social_publish_jobs
        WHERE content_group_id = $1 ORDER BY platform LIMIT 1`,
      [GROUP_ID]
    );
    const media = await resolveJobMedia(rows[0]);
    expect(media.images).toEqual([IMG, IMG2, QR]);
    expect(media.imageCount).toBe(3);
    expect(media.video).toBeNull();
  });

  it('刪除 QR（傳 null）真的會生效（Bug F）', async () => {
    const result = await updateGroupMedia(GROUP_ID, { qr_code_url: null });
    expect(result.updated).toBe(3);

    const { rows } = await pool.query(
      `SELECT qr_code_url FROM social_publish_jobs
        WHERE content_group_id = $1`,
      [GROUP_ID]
    );
    for (const row of rows) {
      expect(row.qr_code_url).toBeNull();
    }
  });

  it('圖片草稿改成影片不會報 multiple assignments（Bug E）', async () => {
    const { rows } = await pool.query(
      `SELECT id FROM social_publish_jobs
        WHERE content_group_id = $1 AND platform = 'threads'`,
      [GROUP_ID]
    );
    const id = rows[0].id;

    // 🔴 這就是前端「圖片草稿換成影片」送出的 payload
    //    → 舊碼會 push media_url 兩次 → Postgres 直接報錯 → 整個儲存失敗
    const job = await updateDraft(id, {
      media_urls: [],              // 圖片清單清空
      media_url: VIDEO,            // 換成影片
    });

    expect(job.media_url).toBe(VIDEO);
    expect(job.media_urls).toEqual([]);

    // 影片不該被當配圖
    const media = await resolveJobMedia(job);
    expect(media.video).toBe(VIDEO);
    expect(media.images).toEqual([]);
  });

  it('回覆鏈不參與群組媒體更新', async () => {
    // 建一則自回覆掛在某個群組成員下面
    const { rows } = await pool.query(
      `SELECT id FROM social_publish_jobs
        WHERE content_group_id = $1 AND platform = 'threads'`,
      [GROUP_ID]
    );
    const parentId = rows[0].id;

    const reply = await createDraft({
      platform: 'threads',
      target_account_id: `${GROUP_ID}-${RUN_TAG}-reply`,
      caption: '[TH] 自回覆（純文字）',
      media_urls: [],
    });
    await pool.query(
      `UPDATE social_publish_jobs
          SET content_group_id = $1, reply_to_job_id = $2
        WHERE id = $3`,
      [GROUP_ID, parentId, reply.id]
    );

    const result = await updateGroupMedia(GROUP_ID, {
      media_urls: [IMG],
    });
    // 只有 3 筆主貼被改（回覆鏈跳過）
    expect(result.updated).toBe(3);
    expect(result.skipped).toBe(1);

    const { rows: replyRows } = await pool.query(
      `SELECT media_urls FROM social_publish_jobs WHERE id = $1`,
      [reply.id]
    );
    expect(replyRows[0].media_urls).toEqual([]);
  });
});

/**
 * ─────────────────────────────────────────────────────────────
 * 路由層測試：真的打 PATCH /api/social/publish/group/<id>/media
 * ─────────────────────────────────────────────────────────────
 *
 * 為什麼要這層
 * ----------
 * 上面的測試直接呼叫 `updateGroupMedia()`（lib 層）。
 * 但 Isaac 實際點的是審核台 → 前端 fetch → **route handler** → lib。
 * 中間的驗證（https 檢查、影片不能當配圖、欄位轉換）都在 route 裡。
 * → 這裡真的打 route handler，確保「審核台按儲存群組媒體」真的能通。
 */
import { PATCH as groupMediaPatch } from '@/app/api/social/publish/group/[groupId]/media/route';

describe('PATCH /api/social/publish/group/<id>/media（路由層）', () => {
  /** 打 route handler（帶 admin 授權） */
  async function callPatch(
    groupId: string,
    body: Record<string, unknown>
  ) {
    const req = new Request(
      `https://goodland-food.vercel.app/api/social/publish/group/${groupId}/media`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-admin-key': process.env.ADMIN_API_KEY ?? 'test-key',
        },
        body: JSON.stringify(body),
      }
    );
    return groupMediaPatch(req as any, {
      params: Promise.resolve({ groupId }),
    });
  }

  beforeAll(async () => {
    // route 的授權走 ADMIN_API_KEY 或 admin_session cookie
    // → 測試時設一個 key（isAdminAuthorized 會讀 process.env）
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY ?? 'test-key';
    await cleanup();
    await seedGroupDrafts();
  });

  afterAll(async () => {
    await cleanup();
  });

  it('帶 https 配圖 → 三平台都更新成功', async () => {
    const res = await callPatch(GROUP_ID, {
      media_urls: [IMG, IMG2],
      qr_code_url: QR,
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.updated).toBe(3);

    const { rows } = await pool.query(
      `SELECT media_urls, qr_code_url FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.media_urls).toEqual([IMG, IMG2]);
      expect(row.qr_code_url).toBe(QR);
    }
  });

  it('非 https 網址 → 400（擋掉）', async () => {
    const res = await callPatch(GROUP_ID, {
      media_urls: ['http://insecure.example.com/a.jpg'],
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('https');
  });

  it('影片網址當配圖 → 400（擋掉）', async () => {
    const res = await callPatch(GROUP_ID, {
      media_urls: ['https://goodland-food.vercel.app/threads/clip.mp4'],
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('影片');
  });

  it('沒帶任何欄位 → 400', async () => {
    const res = await callPatch(GROUP_ID, {});
    expect(res.status).toBe(400);
  });

  it('刪除 QR（傳 null）→ 真的被清掉', async () => {
    const res = await callPatch(GROUP_ID, { qr_code_url: null });
    expect(res.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT qr_code_url FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    for (const row of rows) {
      expect(row.qr_code_url).toBeNull();
    }
  });

  it('未授權 → 401', async () => {
    const saved = process.env.ADMIN_API_KEY;
    delete process.env.ADMIN_API_KEY;
    try {
      const req = new Request(
        `https://goodland-food.vercel.app/api/social/publish/group/${GROUP_ID}/media`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ media_urls: [] }),
        }
      );
      const res = await groupMediaPatch(req as any, {
        params: Promise.resolve({ groupId: GROUP_ID }),
      });
      expect(res.status).toBe(401);
    } finally {
      if (saved) process.env.ADMIN_API_KEY = saved;
    }
  });
});
