/**
 * Facebook / Instagram 授權 CLI
 *
 * 用途：Isaac 在瀏覽器完成 Meta 授權後，把網址列（整串即可）交給這支腳本，
 *       在**本機**完成：
 *         1. 換短效 token
 *         2. 換長效 token（60 天）
 *         3. 取 FB Page id + IG 數字 id
 *         4. 驗證 scope 與 IG 端點可達
 *         5. 寫入 secrets（權限 600）
 *
 * 用法：
 *   npx tsx scripts/fb-ig-authorize-cli.ts "<整串網址或code>"
 *
 * ⚠️ 不會印出 token 值，只印狀態與長度。
 */

import fs from 'node:fs';
import { readEnvValue } from '@/lib/social/credential-store';

const SECRETS = '/home/ihermes/goodland-food/secrets/social.env';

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
    /* 沒就沒了，後面會檢查 */
  }
}

const GRAPH = 'https://graph.facebook.com/v21.0';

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

async function graphPost(path: string, token: string, body: Record<string, string>) {
  const url = `${GRAPH}${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text.slice(0, 300) };
  }
}

/** 從整串網址或純 code 抽出 code */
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
      return {
        code: '',
        error: em || e || '網址裡沒有 code 參數',
      };
    } catch {
      /* 不是網址 */
    }
  }
  // 可能只是 code 本身
  s = s.replace(/#_$/, '').trim();
  return { code: s, error: '' };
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

  const raw = process.argv[2] ?? process.env.FB_IG_OAUTH_CODE ?? '';
  const { code, error } = extractCode(raw);
  if (!code) {
    console.log(`❌ 沒有取得 code：${error}`);
    console.log('   請把你按完「同意」之後瀏覽器網址列的整串貼給我。');
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 取得 code（長度 ${code.length}）`);

  // ── 1. 換短效 token ──
  const shortUrl =
    `${GRAPH}/oauth/access_token` +
    `?client_id=${APP_ID}` +
    `&client_secret=${encodeURIComponent(APP_SECRET)}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
    `&code=${encodeURIComponent(code)}`;
  const shortRes = await (await fetch(shortUrl)).json();
  if (!shortRes.access_token) {
    console.log(`❌ 換 token 失敗：${JSON.stringify(shortRes.error ?? shortRes)}`);
    process.exitCode = 1;
    return;
  }
  const shortToken = String(shortRes.access_token);
  console.log(`✅ 短效 token（長度 ${shortToken.length}）`);

  // ── 2. 換長效 token ──
  const longUrl =
    `${GRAPH}/oauth/access_token` +
    `?grant_type=fb_exchange_token` +
    `&client_id=${APP_ID}` +
    `&client_secret=${encodeURIComponent(APP_SECRET)}` +
    `&fb_exchange_token=${encodeURIComponent(shortToken)}`;
  const longRes = await (await fetch(longUrl)).json();
  if (!longRes.access_token) {
    console.log(`❌ 換長效 token 失敗：${JSON.stringify(longRes.error ?? longRes)}`);
    process.exitCode = 1;
    return;
  }
  const longToken = String(longRes.access_token);
  console.log(`✅ 長效 token（長度 ${longToken.length}）`);

  // ── 3. 看 scope ──
  const dbg = await graphGet('/debug_token', longToken);
  const scopes: string[] = dbg?.data?.scopes ?? [];
  console.log(`\n📋 token scopes：${scopes.join(', ') || '(無)'}`);
  const need = [
    'pages_show_list',
    'pages_read_engagement',
    'pages_manage_posts',
    'instagram_basic',
    'instagram_content_publish',
  ];
  const missing = need.filter((s) => !scopes.includes(s));
  if (missing.length > 0) {
    console.log(`⚠️  缺少權限：${missing.join(', ')}`);
    console.log('   → 這些權限需要「App 審核通過」才會發給你。');
  }

  // ── 4. 取 Page + IG id ──
  const pages = await graphGet('/me/accounts?fields=id,name,access_token,instagram_business_account', longToken);
  const pageList: any[] = pages?.data ?? [];
  console.log(`\n📄 可管理的 Page（${pageList.length}）：`);
  for (const p of pageList) {
    const ig = p.instagram_business_account?.id;
    console.log(
      `   • ${p.name}  page_id=${p.id}` +
        (ig ? `  IG_id=${ig}${ig === p.id ? '  ⚠️ 等於 Page id → 沒綁定 IG 專業帳號' : '  ✅'}` : '  ⚠️ 沒找到連結的 IG 帳號')
    );
  }

  if (pageList.length === 0) {
    console.log('\n❌ 拿不到任何 Page → pages_show_list 可能沒開或沒審核通過。');
  }

  // ── 5. 寫入 secrets ──
  const pageId = pageList[0]?.id ?? process.env.FB_PAGE_ID;
  const igId = pageList[0]?.instagram_business_account?.id ?? '';
  const pageToken = pageList[0]?.access_token ?? longToken;

  upsertSecret('META_PAGE_TOKEN', pageToken);
  upsertSecret('FB_PAGE_ACCESS_TOKEN', pageToken);
  console.log('\n✅ 已寫入 META_PAGE_TOKEN / FB_PAGE_ACCESS_TOKEN');

  if (igId && igId !== pageId) {
    upsertSecret('META_IG_ID', igId);
    upsertSecret('META_IG_TOKEN', pageToken);
    console.log(`✅ 已寫入 META_IG_ID=${igId} / META_IG_TOKEN`);
  } else if (igId) {
    console.log('\n⚠️  IG id 跟 Page id 相同 → Page 沒綁定 IG 專業帳號。');
    console.log('   → 請到 Meta Business Suite → 設定 → Instagram 帳戶，把 @goodland.food 綁上去。');
  } else {
    console.log('\n⚠️  沒找到 IG 帳號 → 需要 instagram_basic 權限 + Page 綁定 IG。');
  }

  // ── 6. 驗證 IG 發布端點可達（只建立 container，不會發布）──
  if (igId && igId !== pageId) {
    console.log('\n🔎 測試 IG container 端點（建立 container，不會發布貼文）…');
    const probe = await graphPost(
      `/${igId}/instagram_graph_api/media`,
      pageToken,
      {
        media_type: 'IMAGE',
        image_url: 'https://goodland-food.vercel.app/threads/family_products_2027.jpg',
        caption: 'probe',
      }
    );
    if (probe.id) {
      console.log(`   ✅ container 建立成功（id=${probe.id}）→ IG 發布權限 OK`);
    } else {
      console.log(`   ❌ ${JSON.stringify(probe.error ?? probe).slice(0, 300)}`);
    }
  }

  console.log('\n完成。下一步：把 IG 草稿的 target 改成真實 IG id。');
}

main().catch((e) => {
  console.log(`❌ ${String(e).slice(0, 400)}`);
  process.exitCode = 1;
});
