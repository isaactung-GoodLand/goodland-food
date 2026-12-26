/**
 * Facebook 粉專授權 CLI
 *
 * 用途：Isaac 在瀏覽器完成 FB 授權後，把網址列（整串即可）交給這支腳本，
 *       在**本機**完成：
 *         1. 換短效 token
 *         2. 換長效 token（60 天）
 *         3. 取 Page id + Page access token
 *         4. 驗證 scope（含 pages_manage_posts）與 Page 的 tasks
 *         5. 寫回 secrets（權限 600）
 *
 * 用法：npx tsx scripts/fb-authorize-cli.ts "<整串網址或code>"
 *
 * ⚠️ 不會印出 token 值，只印狀態與長度。
 */

import fs from 'node:fs';

const SECRETS = '/home/ihermes/goodland-food/secrets/social.env';

function loadEnvFile(path: string): void {
  try {
    for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  } catch {
    /* 沒就沒了 */
  }
}

const GRAPH = 'https://graph.facebook.com/v27.0';

async function graphGet(path: string, token: string): Promise<any> {
  const url = `${GRAPH}${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text.slice(0, 300) };
  }
}

function upsertSecret(key: string, value: string): void {
  let content = '';
  try {
    content = fs.readFileSync(SECRETS, 'utf8');
  } catch {
    content = '';
  }
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(content)) {
    content = content.replace(re, line);
  } else {
    if (content && !content.endsWith('\n')) content += '\n';
    content += line + '\n';
  }
  fs.writeFileSync(SECRETS, content, { mode: 0o600 });
  fs.chmodSync(SECRETS, 0o600);
}

function extractCode(raw: string): { code: string; error: string } {
  let s = (raw || '').trim();
  if (!s) return { code: '', error: '沒收到 code' };

  if (s.includes('code=') || s.includes('error')) {
    try {
      const u = new URL(s);
      const c = u.searchParams.get('code');
      if (c) return { code: c, error: '' };
      const em = u.searchParams.get('error_message');
      const e = u.searchParams.get('error');
      return { code: '', error: em || e || '網址裡沒有 code 參數' };
    } catch {
      /* 不是網址 */
    }
  }
  s = s.replace(/#_$/, '').trim();
  return { code: s, error: '' };
}

async function main(): Promise<void> {
  loadEnvFile(SECRETS);

  const APP_ID = process.env.FB_APP_ID;
  const APP_SECRET = process.env.FB_APP_SECRET;
  const REDIRECT = process.env.FB_REDIRECT_URI;

  if (!APP_ID || !APP_SECRET || !REDIRECT) {
    console.log('❌ 缺少 FB_APP_ID / FB_APP_SECRET / FB_REDIRECT_URI');
    process.exitCode = 1;
    return;
  }

  const raw = process.argv[2] ?? process.env.FB_OAUTH_CODE ?? '';
  const { code, error } = extractCode(raw);
  if (!code) {
    console.log(`❌ 沒有取得 code：${error}`);
    console.log('   請把按完「繼續」之後瀏覽器網址列的整串貼給我。');
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 取得 code（長度 ${code.length}）`);

  // 1. 換短效 token
  //    ⚠️ 2026-12-26：Facebook Login for Business（Unified Login）回傳的 code
  //    必須帶 config_id 參數，否則會回 Invalid Scopes / 不符。
  //    一般 Facebook OAuth 的 code 則不能帶 config_id。
  const configId = process.env.META_FB_CONFIG_ID ?? process.env.FB_CONFIG_ID ?? '';
  const codeQuery =
    `client_id=${APP_ID}` +
    `&client_secret=${encodeURIComponent(APP_SECRET)}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
    `&code=${encodeURIComponent(code)}` +
    (configId ? `&config_id=${encodeURIComponent(configId)}` : '');

  const shortRes = await (
    await fetch(`${GRAPH}/oauth/access_token?${codeQuery}`)
  ).json();
  if (!shortRes.access_token) {
    console.log(`❌ 換 token 失敗：${JSON.stringify(shortRes.error ?? shortRes)}`);
    console.log(
      '   ⚠️ 如果看到 Invalid Scopes → App 的 use case configuration 還沒勾 pages_* 權限。'
    );
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 短效 token（長度 ${String(shortRes.access_token).length}）`);

  // 2. 換長效 token
  const longRes = await (
    await fetch(
      `${GRAPH}/oauth/access_token` +
        `?grant_type=fb_exchange_token` +
        `&client_id=${APP_ID}` +
        `&client_secret=${encodeURIComponent(APP_SECRET)}` +
        `&fb_exchange_token=${encodeURIComponent(shortRes.access_token)}`
    )
  ).json();
  if (!longRes.access_token) {
    console.log(`❌ 換長效 token 失敗：${JSON.stringify(longRes.error ?? longRes)}`);
    process.exitCode = 1;
    return;
  }
  const longToken = String(longRes.access_token);
  console.log(`✅ 長效 token（長度 ${longToken.length}）`);

  // 3. 看 scope
  const dbg = await graphGet('/debug_token', longToken);
  const scopes: string[] = dbg?.data?.scopes ?? [];
  console.log(`\n📋 token scopes：${scopes.join(', ') || '(無)'}`);
  const need = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
  const missing = need.filter((s) => !scopes.includes(s));
  if (missing.length > 0) {
    console.log(`⚠️  缺少權限：${missing.join(', ')}`);
  }

  // 4. 取 Page + Page access token
  const pages = await graphGet(
    '/me/accounts?fields=id,name,access_token,tasks,instagram_business_account',
    longToken
  );
  const list: any[] = pages?.data ?? [];
  console.log(`\n📄 可管理的 Page（${list.length}）：`);
  for (const p of list) {
    const hasCreate = (p.tasks ?? []).some(
      (t: any) => t?.task === 'CREATE_CONTENT' || t?.task === 'MANAGE'
    );
    console.log(
      `   • ${p.name}  page_id=${p.id}  tasks=${(p.tasks ?? []).map((t: any) => t?.task).join(',') || '(無)'}` +
        `${hasCreate ? '  ✅ 有發文權' : '  ⚠️ 缺 CREATE_CONTENT'}`
    );
  }

  if (list.length === 0) {
    console.log('\n❌ 拿不到任何 Page → pages_show_list 沒開或沒審核通過。');
    process.exitCode = 1;
    return;
  }

  // 5. 寫回 secrets
  const page = list[0];
  const pageToken: string = page.access_token ?? longToken;

  upsertSecret('FB_PAGE_ACCESS_TOKEN', pageToken);
  upsertSecret('META_PAGE_TOKEN', pageToken);
  upsertSecret('FB_PAGE_ID', String(page.id));
  upsertSecret('META_PAGE_ID', String(page.id));
  console.log('\n✅ 已寫入 FB_PAGE_ACCESS_TOKEN / META_PAGE_TOKEN / FB_PAGE_ID');

  // 6. 驗證發布端點可達（不帶 message → 只驗權限，不會真的發文）
  const probe = await fetch(`${GRAPH}/${page.id}/feed?access_token=${encodeURIComponent(pageToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const probeJson = await probe.json().catch(() => ({}));
  if (probeJson?.error) {
    const msg = String(probeJson.error.message ?? '');
    console.log(`\n🔎 發布端點探測：${msg.slice(0, 200)}`);
    if (/pages_manage_posts|manage_posts/i.test(msg)) {
      console.log('   → 權限仍未生效，通常需要 App 審核通過。');
    }
  } else {
    console.log('\n🔎 發布端點探測：✅ 端點可用（沒帶內容，不會產生貼文）');
  }

  console.log('\n完成。下一步：把 FB 草稿的 target 確認為這個 page id。');
}

main().catch((e) => {
  console.log(`❌ ${String(e).slice(0, 400)}`);
  process.exitCode = 1;
});
