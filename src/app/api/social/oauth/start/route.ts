/**
 * 一鍵 OAuth 授權頁（FB + IG）
 *
 * Isaac 開這個網址 → 按「開始授權」→ 按 Meta 的「繼續」
 * → 跳回 callback 頁，頁面上會顯示 code → Isaac 把網址貼給秘書
 *
 * 路由：GET /api/social/oauth/start
 */

import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 要申请的权限 —— 必须与 Developer 后台已审核通过的清单一致 */
const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_comments',
  'business_management',
];

/**
 * App ID / redirect URI 直接寫死（不是機密 —— 它們本來就會出現在 OAuth 網址裡）。
 *
 * 為什麼不用環境變數：
 *   Vercel 上還沒設 META_FB_APP_ID / FB_APP_ID → 頁面會回 500，Isaac 打不開。
 *   這兩個值沒有敏感性（App Secret 才是，那個留在 secrets 檔、絕不外送）。
 *
 * ⚠️ 若換 App → 這兩行要跟著改。
 */
const APP_ID = process.env.META_FB_APP_ID ?? process.env.FB_APP_ID ?? '1878093520178299';
const REDIRECT =
  process.env.META_FB_REDIRECT_URI ??
  process.env.FB_REDIRECT_URI ??
  'https://goodland-food.vercel.app/api/social/oauth/callback';

export async function GET() {
  const appId = APP_ID;
  const redirect = REDIRECT;

  if (!appId || !redirect) {
    return NextResponse.json(
      {
        ok: false,
        error: '缺少 App ID / redirect URI',
      },
      { status: 500 }
    );
  }

  const oauthUrl =
    'https://www.facebook.com/v21.0/dialog/oauth' +
    `?client_id=${encodeURIComponent(appId)}` +
    `&redirect_uri=${encodeURIComponent(redirect)}` +
    `&scope=${encodeURIComponent(SCOPES.join(','))}` +
    '&response_type=code';

  const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meta 授權｜甘田 Facebook + Instagram</title>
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
<h1>Meta 授權（Facebook 粉專 + Instagram）</h1>
<p class="sub">甘田食品科技 · 社群發布用</p>

<div class="warn">
這次授權會同時開通 <strong>Facebook 粉專</strong> 與 <strong>Instagram 專業帳號</strong> 的發布權限。
授權完成後，秘書會自動驗證權限、取得 IG 數字 ID，並把 IG 草稿接上。
</div>

<div class="box">
<label>STEP 1 · 按下面按鈕，跳到 Meta 的授權頁</label>
<a class="btn" href="${oauthUrl}">開始授權 →</a>
<p class="meta">會開一個新分頁。請務必用<strong>持有「甘田食品科技 Good Land Food &amp; Tech.」粉專的那個 Facebook 帳號</strong>登入。</p>
</div>

<div class="box">
<label>STEP 2 · 在 Meta 頁面按「繼續」／「完成」</label>
<p>可能會問「是否允許此 App 管理你的粉專？」→ <strong>勾選並繼續</strong>。</p>
<p class="meta">如果看到「此 App 未經審核」之類的錯誤 → 那是權限還在審核中，等過了再來一次。</p>
</div>

<div class="box">
<label>STEP 3 · 把跳回來的網址整串貼給秘書</label>
<p>跳回後網址會長這樣，<strong>整串複製</strong>（含 ?code= 後面全部）貼給 @iHermes_Secretary_bot：</p>
<code>${redirect}?code=AQBxxxxxxx#_</code>
<p class="meta">也可以直接截圖這頁給秘書。code 有效期 1 小時且只能用一次。</p>
</div>

<div class="box">
<label>本次會申请的权限</label>
<code>${SCOPES.join('\n')}</code>
<p class="meta">若後台尚未審核通過，這些權限不會發出來 → 會在頁面上看到權限沒有的情況。</p>
</div>
</div></body></html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
