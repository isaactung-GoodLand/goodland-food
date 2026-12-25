/**
 * Threads 本機授權 CLI
 *
 * 用途：Isaac 在瀏覽器完成 Threads 授權後，把網址列的 code 交給這支腳本，
 *       在**本機**完成：換 token → 取 Threads 帳號 id → 換長效 token → 寫入憑證。
 *
 * 為什麼要獨立一支 CLI（而不是靠 Vercel 的 callback route）：
 *   - Vercel 上還沒設 FB_APP_ID / FB_APP_SECRET → callback route 會直接回錯誤
 *   - 授權 code 在瀏覽器網址列，本機換 token 完全不需要伺服器
 *   - 授權 code 有效期 1 小時且只能用一次 → 越早換掉越好
 *
 * 用法：
 *   npx tsx scripts/threads-authorize-cli.ts <code>
 *   或
 *   THREADS_OAUTH_CODE=... npx tsx scripts/threads-authorize-cli.ts
 *
 * ⚠️ 不會印出 token 值，只印狀態與長度。
 */

import fs from 'node:fs';
import { saveThreadsCredential, readEnvValue } from '@/lib/social/credential-store';
import { exchangeOAuthCode } from '@/lib/social/oauth-callback';

// ── 載入 secrets（只載入需要的變數）──
function loadEnvFile(path: string): void {
  try {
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
    // 沒就沒了，後面會檢查
  }
}

const SECRETS = '/home/ihermes/goodland-food/secrets/social.env';
loadEnvFile(SECRETS);

async function main(): Promise<void> {
  const raw =
    process.env.THREADS_OAUTH_CODE ??
    process.argv[2] ??
    '';

  // ⭐ 2026-12-25：支援 --redirect=<url> 覆寫交換時的 redirect_uri。
  //
  //    為什麼需要：OAuth code 是「綁定」發起授權時那個 redirect_uri 的。
  //    若 Isaac 是用 https://localhost/ 授權的（後台白名單存不進正式網域時的備援），
  //    交換時就必須用同一個值 → 否則 Meta 會拒絕。
  //
  //    用法：npx tsx scripts/threads-authorize-cli.ts --redirect=https://localhost/ "<網址或code>"
  const argv = process.argv.slice(2);
  const redirectArg = argv.find((a) => a.startsWith('--redirect='));
  if (redirectArg) {
    process.env.OAUTH_REDIRECT_URI = redirectArg.split('=').slice(1).join('=');
    argv.splice(argv.indexOf(redirectArg), 1);
    console.log(`ℹ️  交換時使用 redirect_uri: ${process.env.OAUTH_REDIRECT_URI}`);
  }
  const codeArg = argv.find((a) => !a.startsWith('--')) ?? '';

  // ⭐ 2026-12-25：允許直接貼整個網址，自動抽出 code。
  //    Isaac 授權後瀏覽器網址列會是：
  //      https://goodland-food.vercel.app/api/social/oauth/callback?code=AQBxxxx#_
  //    或 error.json?error_message=...&error_code=1349168
  //    不要求他手動撈 code，貼整串進來即可。
  let code = (raw || codeArg).trim();
  let errorHint = '';

  if (code.includes('code=')) {
    try {
      const u = new URL(code);
      // ⚠️ 2026-12-25 修正：先用 searchParams.get('code')，但要避開 error_code。
      //    `error.json?error_code=1349245` 這類錯誤網址的 query 裡沒有真的 code，
      //    但若用 regex /[?&]code=/ 會誤抓到 "error_code=1349245" 的值。
      //    → 改用 URL.searchParams（只認精確的 "code" key）。
      const realCode = u.searchParams.get('code');
      code = realCode ?? '';
      const err = u.searchParams.get('error_message');
      const errCode = u.searchParams.get('error_code');
      if (err) {
        errorHint = `授權網址帶回錯誤：error_code=${errCode ?? '?'}\n${err}\n`;
      }
      // error.json 沒有 code → 這是失敗網址，不是成功網址
      if (!realCode && u.pathname.includes('error.json')) {
        code = '';
      }
    } catch {
      // 不是完整網址 → 當成純 code 處理
      // ⚠️ regex 要用 (?<![?&]) 或明確邊界，避免抓到 "error_code=" 的值
      const m = code.match(/[?&](?:^|[?&])code=([^&#]+)/);
      if (m) code = m[1];
    }
  }

  // 去掉 Meta 附加的 "#_" 尾巴
  code = code.replace(/#_$/, '').trim();

  if (errorHint) {
    console.error(errorHint);
  }

  if (!code) {
    console.error('❌ 缺少授權 code');
    console.error('');
    console.error('   可以貼以下任一種：');
    console.error('   1. 完整網址（推薦）：');
    console.error('      https://goodland-food.vercel.app/api/social/oauth/callback?code=xxxxx#_');
    console.error('   2. 只有 code：xxxxx');
    console.error('');
    console.error('   code 在瀏覽器網址列 ?code= 後面，拿到 # 或 & 為止');
    process.exit(1);
  }

  console.log('=== Threads 本機授權 ===');
  console.log(`  code 長度: ${code.length}`);
  console.log(`  Threads App ID: ${process.env.THREADS_APP_ID ?? '（未設定）'}`);
  console.log('');

  // ── 1. 交換 code → user token ──
  const result = await exchangeOAuthCode(code);

  if (!result.ok) {
    console.error(`❌ 交換失敗：${result.error}`);
    console.error('');
    console.error('常見原因：');
    console.error('  - code 已用過或超過 1 小時 → 重新走一次授權');
    console.error('  - redirect_uri 跟後台「有效 OAuth 重新導向 URI」不一致（注意尾斜線）');
    console.error('  - Threads App Secret 不對');
    process.exit(1);
  }

  console.log('✅ 已換到 user access token');

  // ── 2. 取 Threads 帳號 id ──
  const threadsId = result.threadsId;
  if (!threadsId) {
    console.log('⚠️  未取到 Threads 帳號 id（可能缺 threads_basic scope）');
    process.exit(1);
  }
  console.log(`✅ Threads 帳號 id: ${threadsId}`);

  // ── 3. 長效 token ──
  let threadsToken = result.threadsToken;
  if (!threadsToken) {
    console.log('⚠️  長效 token 交換失敗 → 只存短效 token（1 小時後需重新授權）');
  } else {
    console.log('✅ 已換到長效 token (60 天)');
  }

  // ── 4. 寫入憑證 ──
  const save = saveThreadsCredential({
    threadsUserId: threadsId,
    threadsAccessToken: threadsToken ?? result.token,
  });

  if (!save.ok) {
    console.error(`❌ 寫入憑證失敗：${save.error}`);
    process.exit(1);
  }
  console.log(`✅ 憑證已寫入：${save.written.join('、')}（檔案 ${save.file}）`);

  // 驗證讀回
  for (const key of save.written) {
    const v = readEnvValue(save.file, key);
    console.log(`   ${key}: ${v ? `有值 (len=${v.length})` : '❌ 讀不到'}`);
  }

  // ── 5. 驗證 token 真的能讀 Threads 帳號 ──
  const tokenToCheck = threadsToken ?? result.token;
  try {
    const res = await fetch(
      `https://graph.threads.com/v1.0/me?fields=id,username&access_token=${encodeURIComponent(tokenToCheck)}`
    );
    const data = await res.json();
    if (data?.id) {
      console.log(`✅ token 可讀 Threads 帳號 @${data.username} (id=${data.id})`);
    } else {
      console.log(`❌ token 無法讀 Threads：${data?.error?.message ?? 'unknown'}`);
    }
  } catch (e) {
    console.log(`❌ 連線失敗：${String(e)}`);
  }

  console.log('');
  console.log('下一步：更新 draft 的 target_account_id（把 PENDING_OAUTH 換成真實 id）');
  console.log(`  ${threadsId}`);
}

main().catch((e: unknown) => {
  console.error(`❌ 未預期的錯誤：${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
