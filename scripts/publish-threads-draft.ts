/**
 * 實際發佈一則 Threads 草稿（帶圖）
 *
 * 用法：npx tsx scripts/publish-threads-draft.ts <draft_id>
 *
 * 流程：
 *   1. 從 DB 讀草稿（status='draft' 且 platform='threads'）
 *   2. 建立容器（TEXT + image_url 公開圖片）
 *   3. 輪詢容器狀態直到 FINISHED
 *   4. threads_publish 發佈
 *   5. 回寫 DB（只 UPDATE，不 DELETE）
 */
import { neon } from '@neondatabase/serverless';
import { publishThreadsPost } from '../src/lib/social/publish-threads';

function loadEnvFile(path: string): void {
  try {
    const fs = require('fs') as typeof import('fs');
    const content = fs.readFileSync(path, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // 沒有就沒有，後面會檢查
  }
}

loadEnvFile('/home/ihermes/goodland-food/secrets/social.env');

const THREADS_ID = process.env.META_THREADS_ID || process.env.THREADS_USER_ID || '';
const TOKEN = process.env.THREADS_ACCESS_TOKEN || '';

async function main(): Promise<void> {
  const draftId = process.argv[2];
  if (!draftId) {
    console.error('用法: npx tsx scripts/publish-threads-draft.ts <draft_id>');
    process.exit(1);
  }
  if (!THREADS_ID || !TOKEN) {
    console.error('❌ 缺少 THREADS_USER_ID / THREADS_ACCESS_TOKEN');
    process.exit(1);
  }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('❌ 缺少 DATABASE_URL');
    process.exit(1);
  }

  const sql = neon(dbUrl);
  const rows = await sql`
    select id, caption, media_url from social_publish_jobs
     where id = ${Number(draftId)}
       and status = 'draft'
       and platform = 'threads'
  `;
  if (rows.length === 0) {
    console.error(`❌ 找不到 draft ${draftId}（status=draft, platform=threads）`);
    process.exit(1);
  }

  const row = rows[0] as { id: number; caption: string; media_url: string | null };
  const text = String(row.caption || '').replace(/^\[TH\]\s*/, '').trim();
  const imageUrl = row.media_url || null;

  console.log('=== 發佈草稿 ===\n');
  console.log(`  draft id : ${row.id}`);
  console.log(`  媒體     : ${imageUrl ?? '(無)'}`);
  console.log(`  文字預覽 : ${text.slice(0, 60).replace(/\n/g, ' ')}...`);
  console.log();

  const result = await publishThreadsPost({
    threadsUserId: THREADS_ID,
    token: TOKEN,
    mediaType: imageUrl ? 'IMAGE' : 'TEXT',
    text,
    imageUrl,
    waitBeforePublishMs: 0,
    containerReadyTimeoutMs: 90_000,
    containerPollIntervalMs: 2_000,
  });

  for (const s of result.stages) {
    console.log(`  [${s.ok ? 'OK ' : 'ERR'}] ${s.step}${s.detail ? ` — ${s.detail}` : ''}`);
  }

  if (!result.ok) {
    console.error(`\n❌ 發佈失敗: ${result.error}`);
    process.exit(1);
  }

  console.log(`\n✅ 發佈成功`);
  console.log(`   media id : ${result.contentId}`);
  console.log(`   permalink: https://www.threads.com/@goodland.food/post/${result.contentId}`);

  // 回寫 DB（只 UPDATE）
  try {
    await sql`
      update social_publish_jobs
         set status = 'published',
             target_account_id = ${THREADS_ID},
             content_id = ${result.contentId},
             permalink = ${`https://www.threads.com/@goodland.food/post/${result.contentId}`},
             published_at = now(),
             updated_at = now()
       where id = ${row.id}
    `;
    console.log(`   DB 已更新：draft ${row.id} → published`);
  } catch (e) {
    console.error(`   ⚠️ DB 更新失敗（貼文已發出）:`, e instanceof Error ? e.message : e);
  }
}

main().catch((e) => {
  console.error('❌ 例外:', e);
  process.exit(1);
});
