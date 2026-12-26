/**
 * Facebook 粉專授權頁（一鍵）
 *
 * 為什麼需要：2026-12-26 IG 開通時，我把 FB_PAGE_ACCESS_TOKEN 覆蓋成 IG token，
 *   導致原本的 Page token（含 pages_manage_posts）遺失 → FB 無法發文。
 *   IG token 是 SYSTEM_USER 型、scope 只有 instagram_*，沒有 pages_*。
 *
 * 這個頁面讓 Isaac 重新走一次 Facebook OAuth 授權，
 * 換回帶 pages_manage_posts 的 Page token。
 *
 * 路由：GET /api/social/oauth/start/facebook
 */

import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** FB 發文需要的 scope */
const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
];

const APP_ID = process.env.META_FB_APP_ID ?? process.env.FB_APP_ID ?? '1878093520178299';
const REDIRECT =
  process.env.META_FB_REDIRECT_URI ??
  process.env.FB_REDIRECT_URI ??
  'https://goodland-food.vercel.app/api/social/oauth/callback';

export async function GET() {
  const oauthUrl =
    'https://www.facebook.com/v27.0/dialog/oauth' +
    `?client_id=${encodeURIComponent(APP_ID)}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
    `&scope=${encodeURIComponent(SCOPES.join(','))}` +
    '&response_type=code';

  const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Facebook 粉專授權｜甘田</title>
<style>
body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;
background:#0f1115;color:#e8eaed;margin:0;padding:28px 20px;line-height:1.7}
.wrap{max-width:720px;margin:0 auto}
h1{font-size:22px;margin:0 0 6px}
.sub{color:#9aa0a6;font-size:14px;margin:0 0 24px}
.box{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:18px;margin-bottom:16px}
label{display:block;font-size:12px;color:#9aa0a6;margin-bottom:8px;letter-spacing:.5px}
code{display:block;background:#0b0d11;border:1px solid #2a2f3a;border-radius:8px;
padding:12px;font-size:13px;word-break:break-all;font-family:ui-monospace,Menlo,monospace}
a.btn{display:inline-block;background:#3b82f6;color:#fff;border-radius:8px;
padding:13px 24px;font-size:16px;font-weight:600;text-decoration:none;margin-top:6px}
a.btn:hover{background:#2563eb}
ol{padding-left:22px}
li{margin:9px 0}
.meta{font-size:13px;color:#9aa0a6;margin-top:6px}
.warn{background:#2a1f12;border:1px solid #7a5320;color:#fbbf24;border-radius:8px;
padding:12px 14px;font-size:14px;margin-bottom:16px}
.ok{color:#4ade80;font-weight:600}
</style></head><body><div class="wrap">
<h1>Facebook 粉專重新授權</h1>
<p class="sub">甘田食品科技 · 補回 pages_manage_posts 權限</p>

<div class="warn">
2026-12-26 開通 Instagram 時，粉專的 Page token 被 IG 的 token 取代，
粉專發文權限因此失效。這次授權只會取回粉專存取權，<strong>不會動到 Instagram 的設定</strong>。
</div>

<div class="box">
<label>STEP 1 · 按下面按鈕</label>
<a class="btn" href="${oauthUrl}">開始授權 →</a>
<p class="meta">請務必用<strong>持有「甘田食品科技 Good Land Food &amp; Tech.」粉專的那個 Facebook 帳號</strong>登入。</p>
</div>

<div class="box">
<label>STEP 2 · 在 Meta 頁面按「繼續」</label>
<p>會問「是否允許此 App 管理你的粉專？」→ <strong>勾選並繼續</strong>。</p>
</div>

<div class="box">
<label>STEP 3 · 把跳回來的網址整串貼給秘書</label>
<code>${REDIRECT}?code=AQBxxxxxxx#_</code>
<p class="meta">code 只能用一次、有效期 1 小時。整串複製（含 ?code= 後面全部）貼給 @iHermes_Secretary_bot。</p>
</div>

<div class="box">
<label>本次會申请的权限</label>
<code>${SCOPES.join('\n')}</code>
</div>
</div></body></html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
