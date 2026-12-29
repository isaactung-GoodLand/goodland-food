/**
 * 建立「港式茶餐廳暗語」27 篇草稿 — 三平台（Threads / Facebook / Instagram）
 *
 * ⚠️ 核心安全性質：**這支腳本只寫 draft，永遠不發布。**
 *    發布必須經 Isaac 在審核台 approve（queue.ts 的 claimDue 只取 approved）。
 *
 * 為什麼需要這支腳本
 * -----------------
 * 2026-12-29 實測教訓：
 *   「把文案寫進內容池 JSON」**不等於**貼文會出現在審核台。
 *   內容池只是**來源檔**，貼文要靠排程腳本（threads-daily-schedule.ts /
 *   weekly-content-batch.ts）去建立 draft 才會進 DB。
 *   → 只寫內容池 → 審核台完全看不到 → Isaac 回報「為什麼沒看到」。
 *
 * 所以這支腳本直接從暗語文案 JSON 建立 draft。
 *
 * 素材前置條件
 * ------------
 * ⚠️ 每則的配圖必須**已經部署到線上**（https://goodland-food.vercel.app/threads/<file>）
 *    且 curl 回 200，否則草稿會帶著 404 圖進佇列。
 *    → 執行前會逐一驗證，缺圖就跳過該則並回報。
 *
 * 用法：npx tsx scripts/create-slang-drafts.ts
 */

import { readFileSync, existsSync } from 'node:fs';
import { createDraft, ensurePublishTable } from '@/lib/social/queue';
import { createReplyChain } from '@/lib/social/reply-chain';
import { pool } from '@/lib/db';
import { charLength } from '@/lib/social/text-length';

const RESEARCH = '/home/ihermes/.hermes/profiles/secretary/workspace/research';
const BATCH_FILES = [
  'slang-batch-main.json',
  'slang-batch-A.json',
  'slang-batch-B.json',
  'slang-batch-C.json',
];

/** 配圖在線上公開網址的底 */
const MEDIA_BASE = 'https://goodland-food.vercel.app/threads';

/** 排程：從今天起每天 2 則（08:30 / 12:00），文化篇 */
const START_DATE = new Date();
START_DATE.setHours(0, 0, 0, 0);

const DRAFT_MARKER = '[TH]';

/** 通路輪替（每則配對一個賣場 QR） */
const QR_BY_CHANNEL: Record<string, string> = {
  蝦皮: `${MEDIA_BASE}/qr_shopee.png`,
  酷澎: `${MEDIA_BASE}/qr_coupang.png`,
  'LINE 商店': `${MEDIA_BASE}/qr_line_shop.png`,
  'LINE 帳號': `${MEDIA_BASE}/qr_line_follow.png`,
};

const CHANNELS = ['蝦皮', '酷澎', 'LINE 商店', 'LINE 帳號'];

interface SlangItem {
  id: string;
  slug?: string;
  term: string;
  caption: string;
  caption_full?: string;
  source?: string[];
}

function resolveTargets(): Record<string, string | null> {
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = process.env[k];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return null;
  };
  return {
    threads: pick('META_THREADS_ID', 'THREADS_USER_ID'),
    facebook: pick('META_PAGE_ID', 'FB_PAGE_ID'),
    instagram: pick('META_IG_ID', 'IG_ACCOUNT_ID'),
  };
}

/** 平台文字上限（字元，不是 bytes） */
const PLATFORM_LIMIT: Record<string, number> = {
  threads: 500,
  instagram: 2200,
  facebook: 63206,
};

async function main() {
  const targets = resolveTargets();

  // ── 讀文案 ──
  const items: SlangItem[] = [];
  for (const f of BATCH_FILES) {
    const p = `${RESEARCH}/${f}`;
    if (!existsSync(p)) continue;
    const parsed = JSON.parse(readFileSync(p, 'utf-8')) as SlangItem[];
    items.push(...parsed);
  }
  if (items.length === 0) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: '找不到暗語文案 JSON' }) + '\n'
    );
    process.exitCode = 1;
    return;
  }

  await ensurePublishTable();

  const created: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];
  const failed: Array<Record<string, unknown>> = [];

  // ── 配圖上線檢查（每張都要驗，不能只看第一張）──
  const mediaChecks = new Map<string, boolean>();
  async function mediaReady(file: string): Promise<boolean> {
    if (mediaChecks.has(file)) return mediaChecks.get(file)!;
    const url = `${MEDIA_BASE}/${file}`;
    let ok = false;
    try {
      const res = await fetch(url, { method: 'HEAD' });
      ok = res.ok;
    } catch {
      ok = false;
    }
    mediaChecks.set(file, ok);
    return ok;
  }

  // ── 排程時間：每天 2 則（08:30、12:00）──
  let slotIdx = 0;

  for (const item of items) {
    const file = `slang_${item.id.replace(/-/g, '_')}.jpg`;
    const ready = await mediaReady(file);
    if (!ready) {
      skipped.push({
        id: item.id,
        reason: `配圖未上線或非 200：${MEDIA_BASE}/${file}`,
      });
      continue;
    }

    // 通路輪替
    const channel = CHANNELS[items.indexOf(item) % CHANNELS.length];
    const qr = QR_BY_CHANNEL[channel];
    const mediaUrl = `${MEDIA_BASE}/${file}`;

    // 排程時間：每天 2 則，08:30 / 12:00 交錯
    const dayOffset = Math.floor(slotIdx / 2);
    const hour = slotIdx % 2 === 0 ? 8 : 12;
    const when = new Date(START_DATE);
    when.setDate(when.getDate() + dayOffset);
    when.setHours(hour, 30, 0, 0);
    slotIdx += 1;

    // 三平台各建一筆（文案相同 → 走 content_group_id 讓審核台合成群組卡片）
    const groupId = `g-slang-${item.id}`;

    for (const platform of ['threads', 'facebook', 'instagram'] as const) {
      const targetId = targets[platform];
      if (!targetId) {
        skipped.push({
          id: item.id,
          platform,
          reason: '缺少目標帳號 id',
        });
        continue;
      }

      const limit = PLATFORM_LIMIT[platform];
      const chars = charLength(item.caption);
      if (chars > limit) {
        failed.push({
          id: item.id,
          platform,
          reason: `文字 ${chars} 字元超過 ${platform} 上限 ${limit}`,
        });
        continue;
      }

      const caption = `${DRAFT_MARKER} ${item.caption}`;

      // 去重：先查有沒有同簽章的草稿
      const { rows: dup } = await pool.query(
        `SELECT id, status FROM social_publish_jobs
          WHERE platform = $1 AND target_account_id = $2 AND caption = $3
          LIMIT 1`,
        [platform, targetId, caption]
      );
      if (dup.length > 0) {
        skipped.push({
          id: item.id,
          platform,
          reason: `已存在 #${dup[0].id}（${dup[0].status}）`,
        });
        continue;
      }

      try {
        const job = await createDraft({
          platform,
          target_account_id: targetId,
          media_url: mediaUrl,
          media_path: null,
          media_urls: [mediaUrl],
          qr_code_url: qr,
          content_type: 'culture',
          caption,
          content_group_id: groupId,
        });

        await pool.query(
          `UPDATE social_publish_jobs
              SET scheduled_for = $2, updated_at = NOW()
            WHERE id = $1`,
          [job.id, when.toISOString()]
        );

        // ── 自回覆鏈（發文後立刻 + 15 分鐘）──
        const replies = await createReplyChain(job.id, item.caption, {
          platform,
          target_account_id: targetId,
          media_url: mediaUrl,
          media_path: null,
        });

        created.push({
          id: item.id,
          platform,
          job: job.id,
          group: groupId,
          scheduled_for: when.toISOString(),
          chars,
          channel,
          replies: replies.map((r) => ({
            id: r.jobId,
            afterSeconds: r.afterSeconds,
            chars: r.text.length,
          })),
        });
      } catch (e) {
        failed.push({
          id: item.id,
          platform,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  process.stdout.write(
    JSON.stringify(
      {
        ok: failed.length === 0,
        created_count: created.length,
        created,
        skipped_count: skipped.length,
        skipped,
        failed_count: failed.length,
        failed,
      },
      null,
      2
    ) + '\n'
  );
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e) }) + '\n');
  process.exitCode = 1;
});
