/**
 * Threads 測試發文腳本
 *
 * 用途：實測整條發布鏈路，發一則測試貼文，印出刪除方式。
 *
 * ⚠️ Threads Publishing API **沒有私人可見性參數**（官方參數清單無 visibility/private）。
 *    發出去的貼文是公開的 → 發完必須手動刪除，或用本腳本的 --delete 嘗試 API 刪除。
 *
 * 用法：
 *   npx tsx scripts/threads-test-publish.ts              # 發一則測試貼文
 *   npx tsx scripts/threads-test-publish.ts --delete     # 刪除指定 media id
 *   npx tsx scripts/threads-test-publish.ts --check      # 只檢查憑證現況，不發文
 *
 * 環境變數（從 secrets/social.env 讀）：
 *   META_THREADS_ID / THREADS_USER_ID  ← Threads 帳號 id（不是 Page id）
 *   THREADS_ACCESS_TOKEN / FB_PAGE_ACCESS_TOKEN  ← Threads user token（或退回 Page token）
 */

import { publishThreadsPost, deleteThreadsPost } from '../src/lib/social/publish-threads';

// ─────────────────────────────────────────────────────────────
// 載入憑證（不印值）
// ─────────────────────────────────────────────────────────────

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
      // 去掉可能的引號
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = value;
    }
  } catch (e) {
    // 沒有就沒有，後面會檢查
  }
}

loadEnvFile('/home/ihermes/goodland-food/secrets/social.env');

const THREADS_ID = process.env.META_THREADS_ID || process.env.THREADS_USER_ID || '';
const TOKEN = process.env.THREADS_ACCESS_TOKEN || process.env.FB_PAGE_ACCESS_TOKEN || '';

const args = process.argv.slice(2);
const MODE_DELETE = args.includes('--delete');
const MODE_CHECK = args.includes('--check');

// ─────────────────────────────────────────────────────────────
// 檢查模式
// ─────────────────────────────────────────────────────────────

async function check(): Promise<void> {
  console.log('=== Threads 發布憑證檢查 ===\n');
  console.log(`  META_THREADS_ID / THREADS_USER_ID : ${THREADS_ID ? `有值 (len=${THREADS_ID.length})` : '❌ 未設定'}`);
  console.log(`  Token 來源                       : ${process.env.THREADS_ACCESS_TOKEN ? 'THREADS_ACCESS_TOKEN' : 'FB_PAGE_ACCESS_TOKEN'}`);
  console.log(`  Token 長度                       : ${TOKEN.length}`);

  if (!THREADS_ID) {
    console.log('\n❌ 缺少 Threads 帳號 id → 無法發文。');
    console.log('   需要先完成 Meta 後台權限設定 + 授權流程。');
    console.log('   參考：~/.hermes/profiles/secretary/workspace/meta-setup-guide.md');
    process.exit(1);
  }

  // 實測 token 能不能讀 Threads 帳號
  try {
    const res = await fetch(
      `https://graph.threads.com/v1.0/me?fields=id,username&access_token=${encodeURIComponent(TOKEN)}`
    );
    const data = await res.json();
    if (data?.id) {
      console.log(`\n✅ token 可讀 Threads 帳號: @${data.username} (id=${data.id})`);
      if (data.id !== THREADS_ID) {
        console.log(`   ⚠️ META_THREADS_ID 與 token 回傳的不一致！`);
        console.log(`      設定值: ${THREADS_ID}`);
        console.log(`      實際值: ${data.id}`);
      } else {
        console.log('   ✅ META_THREADS_ID 與 token 相符');
      }
    } else {
      console.log(`\n❌ token 無法讀 Threads 帳號: ${data?.error?.message ?? 'unknown'}`);
      console.log('   → 缺 threads_basic scope。請完成 Meta 後台權限設定 + 重新授權。');
    }
  } catch (e) {
    console.log(`\n❌ 連線失敗: ${String(e)}`);
  }
}

// ─────────────────────────────────────────────────────────────
// 發文
// ─────────────────────────────────────────────────────────────

const TEST_TEXT =
  '【測試貼文】這是甘田 Threads API 發布鏈路測試。發完會刪除。';

async function publish(): Promise<void> {
  if (!THREADS_ID || !TOKEN) {
    console.error('❌ 缺少 META_THREADS_ID 或 token → 無法發文');
    console.error('   先跑：npx tsx scripts/threads-test-publish.ts --check');
    process.exit(1);
  }

  console.log('=== 發送測試貼文 ===\n');
  console.log(`  文字: ${TEST_TEXT}`);
  console.log(`  目標: Threads 帳號 ${THREADS_ID}\n`);

  const result = await publishThreadsPost({
    threadsUserId: THREADS_ID,
    token: TOKEN,
    mediaType: 'TEXT',
    text: TEST_TEXT,
    // 測試貼文不等媒體處理，直接發
    waitBeforePublishMs: 0,
  });

  for (const s of result.stages) {
    console.log(`  [${s.ok ? 'OK ' : 'ERR'}] ${s.step}${s.detail ? ` — ${s.detail}` : ''}`);
  }

  if (!result.ok) {
    console.error(`\n❌ 發布失敗: ${result.error}`);
    process.exit(1);
  }

  console.log(`\n✅ 發布成功`);
  console.log(`   media id : ${result.contentId}`);
  console.log(`\n⚠️  這則貼文是公開的（Threads API 沒有私人可見性參數），請手動刪除：`);
  console.log(`   1. 開 Threads App → 你的貼文 → ⋯ → 刪除`);
  console.log(`   2. 或執行: npx tsx scripts/threads-test-publish.ts --delete ${result.contentId}`);
}

// ─────────────────────────────────────────────────────────────
// 刪除
// ─────────────────────────────────────────────────────────────

async function del(): Promise<void> {
  const contentId = args.find((a) => !a.startsWith('--'));
  if (!contentId) {
    console.error('用法: npx tsx scripts/threads-test-publish.ts --delete <media_id>');
    process.exit(1);
  }
  if (!THREADS_ID || !TOKEN) {
    console.error('❌ 缺少 META_THREADS_ID 或 token');
    process.exit(1);
  }

  console.log(`=== 刪除貼文 ${contentId} ===\n`);
  const result = await deleteThreadsPost({
    threadsUserId: THREADS_ID,
    token: TOKEN,
    contentId,
  });

  if (result.ok) {
    console.log('✅ API 刪除成功');
  } else {
    console.log(`❌ API 刪除失敗: ${result.error}`);
    console.log('\n   請手動刪除：Threads App → 該貼文 → ⋯ → 刪除');
  }
}

// ─────────────────────────────────────────────────────────────

(async () => {
  if (MODE_CHECK) await check();
  else if (MODE_DELETE) await del();
  else await publish();
})();
