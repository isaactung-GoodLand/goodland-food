/**
 * ⭐ 2026-12-29：實測「群組文字更新 API」的完整資料流（對測試庫）。
 *
 * 覆蓋 Isaac 回報的實際症狀：
 *   「web 的文字內容不能修改」
 *
 * 根因：審核台的**群組卡片**（三平台勾選那張）原本完全沒有文字編輯 UI
 *   → 只有唯讀的 <p>{displayCaption(j.caption)}</p>
 *   → 實測 162 筆草稿裡 117 筆帶 content_group_id（72%）都改不了。
 *
 * 這支測試刻意用**真實 DB**（gf_test 隔離庫）跑完整條路徑：
 *   建草稿 → 群組 PATCH 文字 → 讀回來 → 驗安全閘門
 *
 * ⚠️ 不碰正式庫（tests/setup.ts 會把 DATABASE_URL 換成 gf_test）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, updateGroupCaption } from '@/lib/social/queue';
import { charLength } from '@/lib/social/text-length';
import { PATCH as groupCaptionPatch } from '@/app/api/social/publish/group/[groupId]/caption/route';

const GROUP_ID = 'test-group-caption-20261229';

/**
 * 每次執行 unique 的 tag。
 *
 * ⚠️ createDraft 有「內容重複」保護（platform + target_account_id + 內容簽章）
 *    → target_account_id 固定會讓第二次跑測試直接拋 DuplicateContentError。
 */
const RUN_TAG = Math.random().toString(36).slice(2, 10);

async function cleanup() {
  await pool.query(
    `DELETE FROM social_publish_jobs WHERE content_group_id = $1`,
    [GROUP_ID]
  );
}

/** 建立三平台的群組草稿（同一個 content_group_id）。 */
async function seedGroupDrafts(caption = '[TH] 測試群組文字更新'): Promise<number[]> {
  const ids: number[] = [];
  for (const platform of ['threads', 'facebook', 'instagram'] as const) {
    const job = await createDraft({
      platform,
      target_account_id: `${GROUP_ID}-${RUN_TAG}-${platform}`,
      caption,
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

describe('群組文字更新（群組卡片沒有文字編輯 UI）', () => {
  beforeAll(async () => {
    await cleanup();
    await seedGroupDrafts();
  });

  afterAll(async () => {
    await cleanup();
  });

  it('統一文案 → 三個平台的主貼都改到', async () => {
    const result = await updateGroupCaption(GROUP_ID, '統一的新文案');

    expect(result.updated).toBe(3);
    expect(result.skipped).toBe(0);
    expect(result.results.every((r) => r.ok)).toBe(true);

    const { rows } = await pool.query(
      `SELECT id, platform, caption FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      // ⚠️ [TH] marker 必須被保留（排程冪等靠它）→ updateDraft 會自己補回
      expect(row.caption).toBe('[TH] 統一的新文案');
    }
  });

  it('分平台文案 → 每個平台拿到自己的字', async () => {
    const result = await updateGroupCaption(GROUP_ID, {
      threads: 'Threads 精簡版',
      facebook: 'Facebook 完整版',
      instagram: 'Instagram 完整版',
    });

    expect(result.updated).toBe(3);

    const { rows } = await pool.query(
      `SELECT platform, caption FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    const byPlatform = Object.fromEntries(
      rows.map((r: any) => [r.platform, r.caption])
    );
    expect(byPlatform.threads).toBe('[TH] Threads 精簡版');
    expect(byPlatform.facebook).toBe('[TH] Facebook 完整版');
    expect(byPlatform.instagram).toBe('[TH] Instagram 完整版');
  });

  it('回覆鏈不參與群組文字更新', async () => {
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

    const result = await updateGroupCaption(GROUP_ID, '主貼改字');
    // 只有 3 筆主貼被改（回覆鏈跳過）
    expect(result.updated).toBe(3);
    expect(result.skipped).toBe(1);

    const { rows: replyRows } = await pool.query(
      `SELECT caption FROM social_publish_jobs WHERE id = $1`,
      [reply.id]
    );
    expect(replyRows[0].caption).toBe('[TH] 自回覆（純文字）');
  });

  it('已核准的主貼不改（避免核准內容與實際發出的不一致）', async () => {
    const { rows } = await pool.query(
      `SELECT id FROM social_publish_jobs
        WHERE content_group_id = $1 AND platform = 'threads'
          AND reply_to_job_id IS NULL
        ORDER BY id LIMIT 1`,
      [GROUP_ID]
    );
    const threadsId = rows[0].id;
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'approved' WHERE id = $1`,
      [threadsId]
    );

    const result = await updateGroupCaption(GROUP_ID, '已核准的不該被改');
    expect(result.updated).toBe(2);
    // 跳過 2 筆：1 筆已核准的主貼 + 1 筆回覆鏈
    expect(result.skipped).toBe(2);

    const approved = result.results.find((r) => r.id === threadsId);
    expect(approved?.ok).toBe(false);
    expect(approved?.reason).toContain('approved');

    const { rows: after } = await pool.query(
      `SELECT caption FROM social_publish_jobs WHERE id = $1`,
      [threadsId]
    );
    expect(after[0].caption).not.toBe('[TH] 已核准的不該被改');

    // 還原成 draft（讓後面的測試可以繼續改）
    await pool.query(
      `UPDATE social_publish_jobs SET status = 'draft' WHERE id = $1`,
      [threadsId]
    );
  });
});

/**
 * ─────────────────────────────────────────────────────────────
 * 路由層測試：真的打 PATCH /api/social/publish/group/<id>/caption
 * ─────────────────────────────────────────────────────────────
 *
 * 為什麼要這層
 * ----------
 * 上面的測試直接呼叫 `updateGroupCaption()`（lib 層）。
 * 但 Isaac 實際點的是審核台 → 前端 fetch → **route handler** → lib。
 * 中間的驗證（字元上限檢查、授權、群組上限取最小值）都在 route 裡。
 */
describe('PATCH /api/social/publish/group/<id>/caption（路由層）', () => {
  /** 打 route handler（帶 admin 授權） */
  async function callPatch(groupId: string, body: Record<string, unknown>) {
    const req = new Request(
      `https://goodland-food.vercel.app/api/social/publish/group/${groupId}/caption`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-admin-key': process.env.ADMIN_API_KEY ?? 'test-key',
        },
        body: JSON.stringify(body),
      }
    );
    return groupCaptionPatch(req as any, {
      params: Promise.resolve({ groupId }),
    });
  }

  beforeAll(async () => {
    // route 的授權走 ADMIN_API_KEY 或 admin_session cookie
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY ?? 'test-key';
    await cleanup();
    await seedGroupDrafts();
  });

  afterAll(async () => {
    await cleanup();
  });

  it('帶 caption → 三平台都更新成功', async () => {
    const res = await callPatch(GROUP_ID, { caption: '路由層測試文案' });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.updated).toBe(3);
    // 群組共同上限 = 三平台最小值 = Threads 的 500
    expect(data.limit).toBe(500);

    const { rows } = await pool.query(
      `SELECT caption FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.caption).toBe('[TH] 路由層測試文案');
    }
  });

  it('帶 captions（分平台）→ 每個平台各自的字', async () => {
    const res = await callPatch(GROUP_ID, {
      captions: { threads: '短', facebook: '長一點', instagram: '長一點' },
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.updated).toBe(3);

    const { rows } = await pool.query(
      `SELECT platform, caption FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    const byPlatform = Object.fromEntries(
      rows.map((r: any) => [r.platform, r.caption])
    );
    expect(byPlatform.threads).toBe('[TH] 短');
    expect(byPlatform.facebook).toBe('[TH] 長一點');
    expect(byPlatform.instagram).toBe('[TH] 長一點');
  });

  it('文字超過群組共同上限（Threads 500）→ 409（擋下，不截斷）', async () => {
    const tooLong = '茶'.repeat(501);
    expect(charLength(tooLong)).toBe(501);

    const res = await callPatch(GROUP_ID, { caption: tooLong });
    const data = await res.json();

    expect(res.status).toBe(409);
    expect(data.error).toContain('上限');
    expect(data.chars).toBe(501);
    expect(data.limit).toBe(500);

    // ⚠️ 超標的文案**沒有**被寫進 DB（不會靜默截斷）
    const { rows } = await pool.query(
      `SELECT caption FROM social_publish_jobs
        WHERE content_group_id = $1 AND reply_to_job_id IS NULL`,
      [GROUP_ID]
    );
    for (const row of rows) {
      expect(charLength(row.caption)).toBeLessThanOrEqual(500);
    }
  });

  it('沒帶任何文案欄位 → 400', async () => {
    const res = await callPatch(GROUP_ID, {});
    expect(res.status).toBe(400);
  });

  it('群組不存在 → 404', async () => {
    const res = await callPatch('不存在的群組-xyz', { caption: '測試' });
    expect(res.status).toBe(404);
  });

  it('未授權 → 401', async () => {
    const saved = process.env.ADMIN_API_KEY;
    delete process.env.ADMIN_API_KEY;
    try {
      const req = new Request(
        `https://goodland-food.vercel.app/api/social/publish/group/${GROUP_ID}/caption`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ caption: '測試' }),
        }
      );
      const res = await groupCaptionPatch(req as any, {
        params: Promise.resolve({ groupId: GROUP_ID }),
      });
      expect(res.status).toBe(401);
    } finally {
      if (saved) process.env.ADMIN_API_KEY = saved;
    }
  });
});
