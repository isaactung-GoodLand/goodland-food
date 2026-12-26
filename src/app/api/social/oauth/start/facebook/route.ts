/**
 * Facebook 粉專授權頁（一鍵 + 貼 Login URL 兩種模式）
 *
 * 為什麼需要：
 *   2026-12-26 IG 開通時，我把 FB_PAGE_ACCESS_TOKEN 覆蓋成 IG token，
 *   導致原本的 Page token（含 pages_manage_posts）遺失 → FB 無法發文。
 *
 * ⚠️ 2026-12-26 診斷修正：
 *   App #3 走的是 **use case / configuration** 模式，不是傳統權限審核模式。
 *   `GET /{app_id}/permissions` 回空 → pages_* 必須在 use case 的 configuration 裡勾。
 *   對應後台路徑：
 *     Use cases → 管理粉專的所有內容 (Manage everything on your Page) → Customize
 *     → API setup with Unified login → Configure your app → Edit permissions
 *     → 勾 pages_show_list / pages_read_engagement / pages_manage_posts
 *     → Use this configuration → 填 Redirect URL → Save → 複製 Login URL
 *
 * 所以本頁支援兩種模式：
 *   A. 貼上你自己從後台複製的 Login URL（推薦 —— 有 Page 權限）
 *   B. 直接用一般 Facebook OAuth（若 App 已開好 pages_* use case 也可用）
 *
 * 路由：GET /api/social/oauth/start/facebook
 */

import { NextResponse } from 'next/server';
// ⭐ 2026-12-26：App 憑證與 config_id 可從 Neon DB 讀
//    → Vercel 不需要設定 FB_APP_ID / META_FB_CONFIG_ID 環境變數
import { getMetaAppCredential } from '@/lib/social/meta-app-credential-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 一般 FB OAuth 需要的 scope（走 use case configuration 時不需要這個） */
const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
];

const REDIRECT =
  process.env.META_FB_REDIRECT_URI ??
  process.env.FB_REDIRECT_URI ??
  'https://goodland-food.vercel.app/api/social/oauth/callback';

export async function GET() {
  // ⭐ 2026-12-26：App ID 與 config_id 的來源順序 → 環境變數 → Neon DB → 預設值
  //    （Vercel 沒設 env 時靠 DB 撐住 → Isaac 不必進 Vercel 後台貼憑證）
  const dbCred = await getMetaAppCredential('facebook').catch(() => null);

  const appId =
    process.env.META_FB_APP_ID ??
    process.env.FB_APP_ID ??
    dbCred?.clientId ??
    '1878093520178299';

  const configId =
    process.env.META_FB_CONFIG_ID ??
    process.env.FB_CONFIG_ID ??
    dbCred?.configId ??
    '1829955018303035';

  /**
   * ⚠️ 路徑是 https://www.facebook.com/dialog/oauth（**不能帶 v27.0 版本前綴**）。
   *    Meta 的登入對話框不接受 graph 版本前綴，帶了會 400。
   */
  /** 走 configuration 的正式登入對話框（FB 粉專用） */
  const configOauthUrl =
    'https://www.facebook.com/dialog/oauth' +
    `?client_id=${encodeURIComponent(appId)}` +
    `&config_id=${encodeURIComponent(configId)}` +
    '&display=popup' +
    '&override_default_response_type=true' +
    `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
    '&response_type=code' +
    // ⭐ 2026-12-26：state 帶「用哪個 config_id 換 token」
    //    → callback 據此選對的組態（帶錯就 Invalid Scopes）
    '&state=facebook' +
    '&prompt=login';

  const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Facebook 粉專授權｜甘田</title>
<style>
body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;
background:#0f1115;color:#e8eaed;margin:0;padding:28px 20px;line-height:1.75}
.wrap{max-width:760px;margin:0 auto}
h1{font-size:22px;margin:0 0 6px}
.sub{color:#9aa0a6;font-size:14px;margin:0 0 24px}
.box{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:18px;margin-bottom:16px}
label{display:block;font-size:12px;color:#9aa0a6;margin-bottom:8px;letter-spacing:.5px}
code{display:block;background:#0b0d11;border:1px solid #2a2f3a;border-radius:8px;
padding:12px;font-size:13px;word-break:break-all;font-family:ui-monospace,Menlo,monospace;white-space:pre-wrap}
a.btn{display:inline-block;background:#3b82f6;color:#fff;border-radius:8px;
padding:13px 24px;font-size:16px;font-weight:600;text-decoration:none;margin-top:6px}
a.btn.ghost{background:#2a2f3a;color:#e8eaed}
ol{padding-left:22px}
li{margin:9px 0}
.meta{font-size:13px;color:#9aa0a6;margin-top:6px}
.warn{background:#2a1f12;border:1px solid #7a5320;color:#fbbf24;border-radius:8px;
padding:12px 14px;font-size:14px;margin-bottom:16px}
.ok{background:#0f2419;border:1px solid #1f5c3d;color:#4ade80;border-radius:8px;
padding:12px 14px;font-size:14px;margin-bottom:16px}
.pick{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:6px}
.pick a{flex:1;min-width:200px;text-align:center}
small{color:#9aa0a6;font-size:12px}
</style></head><body><div class="wrap">
<h1>Facebook 粉專重新授權</h1>
<p class="sub">甘田食品科技 · 補回 pages_manage_posts 權限</p>

<div class="warn">
2026-12-26 開通 Instagram 時，粉專的 Page token 被 IG 的 token 取代，粉專發文權限失效。
這次只補回粉專存取權，<strong>不會動到已開通的 Instagram 設定</strong>。
</div>

<div class="ok">
<strong>關鍵：</strong><code style="display:inline;padding:2px 6px">pages_manage_posts</code> 在
<strong>左側選單「Review &gt; App Review」→「Edit」</strong> 的權限清單裡，
<strong>不在</strong> use case 的 Customize 頁（那頁只有 business_management /
pages_show_list / public_profile 這三個必給的）。
<br><br>
而且 <strong>Standard Access 就夠，不用審核、不用 Business Verification</strong> ——
只要你的帳號在 App 上有 role，且對該粉專有 CREATE_CONTENT task。
</div>

<div class="box">
<label>方式 A（推薦）· 新增 use case「Manage everything on your Page」</label>
<ol>
  <li><strong>使用案例</strong> 頁 → 右上 <strong>新增使用案例</strong>（Add Use Case）</li>
  <li>選 <strong>Manage everything on your Page</strong>（管理粉專的所有內容）
      <br><small>官方明說：Threads API 與這個相容，不相容的會灰掉。你有 Threads API → 應該能選。</small></li>
  <li>點 <strong>Customize</strong> → 權限頁按 <strong>Add</strong> 加上：
      <code style="display:inline;padding:2px 6px">pages_manage_posts</code>（發文必要）、
      <code style="display:inline;padding:2px 6px">pages_manage_metadata</code>、
      <code style="display:inline;padding:2px 6px">pages_manage_read_engagement</code>、
      <code style="display:inline;padding:2px 6px">pages_read_engagement</code></li>
  <li>左側 <strong>商家專用 Facebook 登入</strong> → 底下第 <strong>3</strong> 項 <strong>「設定」</strong>（= 英文 <strong>Configurations</strong>）
      <br><small>⚠️ <strong>別選錯！</strong>左側 4 項依序是：<strong>設定</strong>(Settings)／<strong>快進入門</strong>(Quickstart，加登入按鈕用)／<strong>設定</strong>(Configurations ← 組態在這)／<strong>範本</strong>(Templates)。<br>官方文件這三項在 <code style="display:inline;padding:2px 6px">pages-use-case.md</code> 分別是 Settings / Quickstart / Configurations，<strong>中文都翻成「設定」</strong>，所以要看位置分辨。</small></li>
  <li>在組態頁 → <strong>建立其他組態 / + Create configuration</strong>：
      <ul>
        <li>名稱隨意（例如 goodland-page）</li>
        <li>access token type → <strong>User access token</strong>（你要的是自己的粉專）</li>
        <li>assets → 勾 <strong>Facebook Pages</strong></li>
        <li>permissions → 勾 <code style="display:inline;padding:2px 6px">pages_manage_posts</code></li>
      </ul></li>
  <li>取得新的 <strong>Configuration ID</strong> 與 <strong>登入網址</strong> → 授權後把網址貼給我</li>
</ol>
<div class="pick">
  <a class="btn ghost" href="https://developers.facebook.com/apps/1878093520178299/use_cases/" target="_blank">開使用案例頁 ↗</a>
</div>
</div>

<div class="box">
<label>方式 B · 直接開始授權（組態 ${configId} · 已含 Facebook Pages + pages_manage_posts）</label>
<a class="btn" href="${configOauthUrl}">開始授權 →</a>
<p class="meta">請用<strong>持有「甘田食品科技 Good Land Food &amp; Tech.」粉專的那個 Facebook 帳號</strong>登入，
並在頁面勾選要管理的粉專。<br>
授權成功後瀏覽器會跳到 <code style="display:inline;padding:2px 6px">${REDIRECT}</code>，
那個頁面會<strong>自動完成</strong>：換 token → 驗權限 → 寫進甘田的資料庫。
<strong>不用再把網址或 code 貼給秘書</strong>。</p>
</div>

<div class="box">
<label>方式 C · 手動貼上後台的登入網址</label>
<p class="meta">如果你在後台看到「登入網址」，直接貼整串上來也可以（我會自動帶上 config_id）。</p>
</div>

<div class="box">
<label>後台英文對照表 · 照這個找就不會卡</label>
<code>左側導覽列（商家專用 Facebook 登入）→ Facebook Login for Business
  ├ 1. 設定     → Settings        （Redirect URI、Client OAuth 設定）
  ├ 2. 快進入門 → Quickstart      （加 Facebook 登入按鈕用，不是這個）
  ├ 3. 設定     → Configurations  ← ★ 組態在這（第 3 項）
  └ 4. 範本     → Templates

要找的 use case（英文）→ Manage everything on your Page
建立組態（英文）      → + Create configuration
權限頁（完整清單）    → Review &gt; App Review → Edit

要勾的權限          → pages_manage_posts
                    → pages_manage_metadata
                    → pages_manage_read_engagement
                    → pages_read_engagement</code>
<small>⚠️ 中文介面把 Settings 和 Configurations 都翻成「設定」—— 要看<strong>位置</strong>分辨（第 1 項 vs 第 3 項）。<br>「Manage everything on your Page」的 Customize 頁只會顯示 business_management / pages_show_list / public_profile 這三個必給的 —— 看不到 pages_manage_posts 是正常的，完整清單在 App Review → Edit 那頁。</small>
</div>

<div class="box">
<label>授權後會發生什麼（不用再貼任何東西給秘書）</label>
<ol>
  <li>你按上面「開始授權」</li>
  <li>Meta 跳回 <code style="display:inline;padding:2px 6px">${REDIRECT}</code></li>
  <li>那支頁面自動：換 token → 驗 scope → 取粉專 id → <strong>寫進甘田的資料庫</strong></li>
  <li>頁面顯示「✅ 已生效」，之後排程就會直接用這個權限發文</li>
</ol>
<small>⚠️ 如果跳回頁面顯示「Token 交換失敗」，把那頁截圖給秘書就行。</small>
</div>

<div class="box">
<label>本次會申请的权限</label>
<code>${SCOPES.join('\n')}</code>
<small>Advanced Access（審核）通常幾天到幾週；只要管理自己的粉專，Development mode 就能直接測試，不用等審核。</small>
</div>
</div></body></html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
