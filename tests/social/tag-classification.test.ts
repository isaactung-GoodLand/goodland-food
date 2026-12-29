/**
 * ⭐ 2026-12-29：tag 分類功能的端到端實測（對測試庫 gf_test）
 *
 * 覆蓋：
 *   1. DB schema：tags TEXT[] 欄位存在 + GIN index
 *   2. lib 層：updateJobTags / listGroupJobs 的 tag 讀寫
 *   3. route 層：PATCH /api/social/publish/<id>/tags
 *   4. route 層：PATCH /api/social/publish/group/<groupId>/tags（一次套用到三平台）
 *   5. 群組軟關閉：DELETE /api/social/publish/group/<groupId>
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '@/lib/db';
import { createDraft, listGroupJobs, updateJobTags, softDeleteGroup } from '@/lib/social/queue';

const GROUP_ID = 'test-tag-group-20261229';
const RUN_TAG = Math.random().toString(36).slice(2, 10);

async function cleanup() {
  await pool.query(
    `DELETE FROM social_publish_jobs WHERE content_group_id = $1`,
    [GROUP_ID]
  );
}

async function seed() {
  for (const platform of ['threads', 'facebook', 'instagram'] as const) {
    const job = await createDraft({
      platform,
      target_account_id: `${GROUP_ID}-${RUN_TAG}-${platform}`,
      caption: '[TH] tag 測試草稿',
      media_urls: [],
    });
    await pool.query(
      `UPDATE social_publish_jobs SET content_group_id = $1 WHERE id = $2`,
      [GROUP_ID, job.id]
    );
  }
}

describe('tag 分類功能（Isaac：web 加 tag 待核準，作為分類）', () => {
  beforeAll(async () => {
    // route 的授權走 ADMIN_API_KEY 或 admin_session cookie
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY ?? 'test-key';
    await cleanup();
    await seed();
  });
  afterAll(async () => {
    await cleanup();
  });

  it('DB schema：tags TEXT[] 欄位 + GIN index 存在', async () => {
    const { rows } = await pool.query(
      `SELECT column_name, data_type FROM information_schema.columns
        WHERE table_name = 'social_publish_jobs' AND column_name = 'tags'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].data_type).toBe('ARRAY');

    const { rows: idx } = await pool.query(
      `SELECT indexname FROM pg_indexes
        WHERE tablename = 'social_publish_jobs' AND indexname = 'idx_social_jobs_tags'`
    );
    expect(idx).toHaveLength(1);
  });

  it('lib 層：updateJobTags 寫入 + listGroupJobs 讀回', async () => {
    const jobs = await listGroupJobs(GROUP_ID);
    expect(jobs).toHaveLength(3);

    const t = jobs[0];
    await updateJobTags(t.id, ['港式暗語', '產品']);
    const { rows } = await pool.query(
      `SELECT tags FROM social_publish_jobs WHERE id = $1`,
      [t.id]
    );
    expect(rows[0].tags.slice().sort()).toEqual(['港式暗語', '產品'].sort());
  });

  it('route 層：PATCH /api/social/publish/<id>/tags', async () => {
    const { PATCH } = await import('@/app/api/social/publish/[id]/tags/route');
    const { rows } = await pool.query(
      `SELECT id FROM social_publish_jobs WHERE content_group_id = $1 LIMIT 1`,
      [GROUP_ID]
    );
    const id = rows[0].id;
    const req = new Request(`https://goodland-food.vercel.app/api/social/publish/${id}/tags`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-admin-key': 'test-key' },
      body: JSON.stringify({ tags: ['文化篇'] }),
    });
    const res = await PATCH(req as any, { params: Promise.resolve({ id: String(id) }) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    const { rows: after } = await pool.query(
      `SELECT tags FROM social_publish_jobs WHERE id = $1`, [id]
    );
    expect(after[0].tags).toEqual(['文化篇']);
  });

  it('route 層：PATCH group/tags → 三平台一次套用', async () => {
    const { PATCH } = await import(
      '@/app/api/social/publish/group/[groupId]/tags/route'
    );
    const req = new Request(
      `https://goodland-food.vercel.app/api/social/publish/group/${GROUP_ID}/tags`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-admin-key': 'test-key' },
        body: JSON.stringify({ tags: ['港式暗語', '過年'] }),
      }
    );
    const res = await PATCH(req as any, {
      params: Promise.resolve({ groupId: GROUP_ID }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.updated).toBe(3);

    const jobs = await listGroupJobs(GROUP_ID);
    for (const j of jobs) {
      expect(j.tags.sort()).toEqual(['港式暗語', '過年']);
    }
  });

  it('群組軟關閉：status → deleted（資料保留，不真的刪）', async () => {
    const result = await softDeleteGroup(GROUP_ID, '測試軟關閉');
    expect(result.deleted).toBeGreaterThan(0);

    const { rows } = await pool.query(
      `SELECT status, caption FROM social_publish_jobs WHERE content_group_id = $1`,
      [GROUP_ID]
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.status).toBe('deleted');
      // 🔴 紅線：caption 必須保留（可查可稽核）
      expect(r.caption).toBeTruthy();
    }
  });
});
