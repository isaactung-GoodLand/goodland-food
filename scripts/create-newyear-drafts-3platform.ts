/**
 * 建立 2027/1/1 新年貼文草稿 — 三平台各一版文案，圖片同一張
 *
 * ⚠️ 只寫 draft，永遠不發布。發布必須經 Isaac 在後台 approve。
 *
 * 三版文案風格（依各平台現有草稿的語氣）：
 *   - Facebook：長文 + hashtag + 「留言或私訊」
 *   - Instagram：短一點、視覺感強、emoji 點綴 + hashtag
 *   - Threads：口語、有留白、單一觀點 + 提問
 *
 * 用法：npx tsx scripts/create-newyear-drafts-3platform.ts
 */

import { createDraft, ensurePublishTable } from '@/lib/social/queue';
import { createReplyChain } from '@/lib/social/reply-chain';

const FAM =
  'https://goodland-food.vercel.app/threads/family_products_2027.jpg';

const DRAFT_MARKER = '[TH]';

/** LINE 短連結尾巴（Isaac 2026-12-26 指示：每段文案最後都要加） */
const LINE_CTA = '\n\n加LINE了解更多：https://lin.ee/hGCeV0A';

/** 排定時間：2027-01-01 09:00 台北 */
const WHEN_ISO = '2027-01-01T01:00:00.000Z';

function resolveThreadsId(): string | null {
  for (const key of ['META_THREADS_ID', 'THREADS_USER_ID']) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

function resolvePageId(): string | null {
  for (const key of ['META_PAGE_ID', 'FB_PAGE_ID']) {
    const v = process.env[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

/** ── Facebook 版：長文 + hashtag + 行動呼籲 ── */
const FB_CAPTION = `新年快樂｜三點三陪你把一整年的好茶，泡成過年的味道

過年最暖的，不是年夜飯，是有人替你留了一杯茶。

我們把一整年的功夫都放進去：
斯里蘭卡高山茶園的茶葉、拼配好的茶底、對得剛好的淡奶，
還有那台讓味道穩定下來的煮茶機。

煮茶機在櫃台上靜靜站著，旁邊是剛拆封的錫蘭好茶，
再過去是港式奶茶獨享茶包，還有兩杯剛做好的成品——
港式奶茶一杯、檸檬茶一杯。

你店裡的每一杯、每一個年會，都是這樣一杯一杯累積的。

新的一年，願你手裡那杯，就是想喝的那一杯。

羊年，平安喜樂。
` +
  LINE_CTA +
  `

#三點三,#甘田食品,#港式奶茶,#絲襪奶茶,#錫蘭紅茶,#煮茶機,#快速煮茶機,#茶葉,#茶包,#開店,#茶飲,#手搖店,#茶飲原料,#新年快樂,#羊年`;

/** ── Instagram 版：短一點、視覺感強、emoji ── */
const IG_CAPTION = `新的一年，願你手裡那杯，就是想喝的那一杯。🧧

過年最暖的，不是年夜飯，
是有人替你留了一杯茶。

三點三把一整年的功夫都放進去了——
高山茶園的茶葉、拼好的茶底、剛好的淡奶，
還有那台讓味道不亂的煮茶機。

☕️ 錫蘭好茶
🧋 港式奶茶獨享茶包
🍋 港式奶茶 ＋ 檸檬茶

羊年，平安喜樂。🐑
` +
  LINE_CTA +
  `

#三點三 #甘田食品 #港式奶茶 #絲襪奶茶 #錫蘭紅茶 #煮茶機 #茶包 #茶葉 #開店 #茶飲 #手搖店 #新年快樂 #羊年`;

/** ── Threads 版：口語、留白、提問 ── */
const TH_CAPTION = `新的一年，願你手裡那杯，就是想喝的那一杯。

過年最暖的，不是年夜飯，是有人替你留了一杯茶。

三點三從茶葉開始，把一整年的功夫都放進去：
拼配好的茶底、對得剛好的淡奶、還有那台把味道煮穩的機器。

願你 2027 年，
喝茶有底，做人有味，
回頭時，身邊都還有人。

羊年，平安喜樂。` + LINE_CTA;

async function main() {
  const { pool: dbPool } = await import('@/lib/db');
  await ensurePublishTable();

  const threadsId = resolveThreadsId();
  const pageId = resolvePageId();

  const created: Array<Record<string, unknown>> = [];

  const targets: Array<{
    platform: 'threads' | 'facebook' | 'instagram';
    targetId: string | null;
    caption: string;
    withReplyChain: boolean;
    label: string;
  }> = [
    {
      platform: 'threads',
      targetId: threadsId,
      caption: TH_CAPTION,
      withReplyChain: true,
      label: 'Threads（口語 + 提問）',
    },
    {
      platform: 'facebook',
      targetId: pageId,
      caption: FB_CAPTION,
      withReplyChain: false,
      label: 'Facebook（長文 + hashtag + 行動呼籲）',
    },
    {
      platform: 'instagram',
      targetId: null, // ⚠️ IG 數字 ID 尚未取得 → 先不建，避免建了發不出去
      caption: IG_CAPTION,
      withReplyChain: false,
      label: 'Instagram（短 + emoji + hashtag）',
    },
  ];

  for (const t of targets) {
    if (!t.targetId) {
      created.push({
        step: t.platform,
        skipped: '缺少目標帳號 id（IG 數字 ID 尚未取得）',
        label: t.label,
      });
      continue;
    }

    const caption = `${DRAFT_MARKER} ${t.caption}`;
    const { rows: dup } = await dbPool.query(
      `SELECT id FROM social_publish_jobs
        WHERE platform = $1 AND caption = $2 LIMIT 1`,
      [t.platform, caption]
    );
    if (dup.length > 0) {
      created.push({
        step: t.platform,
        skipped: `已存在草稿 #${dup[0].id}`,
        label: t.label,
      });
      continue;
    }

    const job = await createDraft({
      platform: t.platform,
      target_account_id: t.targetId,
      media_url: FAM,
      media_path: null,
      media_urls: [FAM],
      qr_code_url: null,
      content_type: 'culture',
      caption,
    });

    await dbPool.query(
      `UPDATE social_publish_jobs SET scheduled_for = $2, updated_at = NOW() WHERE id = $1`,
      [job.id, WHEN_ISO]
    );

    created.push({
      step: t.platform,
      id: job.id,
      label: t.label,
      scheduled_for: WHEN_ISO,
      caption_chars: caption.length,
      media: FAM,
    });

    if (t.withReplyChain) {
      const replies = await createReplyChain(job.id, t.caption, {
        platform: t.platform,
        target_account_id: t.targetId,
        media_url: FAM,
        media_path: null,
      });
      created.push({
        step: `${t.platform}_reply_chain`,
        parent: job.id,
        replies: replies.map((r) => ({
          id: r.jobId,
          afterSeconds: r.afterSeconds,
          role: r.role,
          chars: r.text.length,
        })),
      });
    }
  }

  process.stdout.write(JSON.stringify({ ok: true, created }, null, 2) + '\n');
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e) }) + '\n');
  process.exitCode = 1;
});
