import { NextRequest, NextResponse } from 'next/server';
import { exchangeOAuthCode } from '@/lib/social/oauth-callback';
import { saveThreadsCredential } from '@/lib/social/credential-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Meta OAuth 回呼 API，用來接收授權後的 code
 * 不可要求 admin session
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  // ⚠️ 2026-12-25：官方文件明確說授權回跳的網址末尾會多一段 "#_"，
  //    「it is not part of the code itself, so strip it out」。
  //    它在 fragment（不進 query），但保險起見仍剝掉。
  const rawCode = searchParams.get('code') ?? '';
  const code = rawCode.replace(/#_$/, '').trim();
  const error = searchParams.get('error');
  const errorDescription = searchParams.get('error_description');
  // ⭐ 頁面版 vs JSON 版：頁面版顯示 code 給 Isaac 複製，JSON 版給頁面上的 fetch 用
  const mode = searchParams.get('mode') ?? 'html';

  // ⭐⭐ 2026-12-25 新增（關鍵）：無條件優先回 200 的 HTML 頁。
  //
  // 為什麼：Meta 後台儲存 Threads 的 redirect URI 時，可能會「抓取（fetch）該網址」
  // 來驗證 HTTPS 可用性。若該 URL 回 4xx/5xx，後台會判定
  // 「Invalid redirect oauth uri」而拒絕儲存（這正好對應 Isaac 回報的錯誤）。
  //
  // → 所以這支 route 現在「不管有沒有 code」都先回 200，
  //    code 仍然完整顯示在頁面上（Isaac 複製給秘書即可），
  //    真正的 token 交換改由本機 CLI 做（gf-src/scripts/threads-authorize-cli.ts）。
  //
  // ⚠️ 這樣也代表 Vercel 上不需要設定 FB_APP_ID/FB_APP_SECRET。
  if (mode !== 'json') {
    const hasCode = !!code && !error;
    const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Threads 授權｜甘田</title>
<style>
body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;
background:#0f1115;color:#e8eaed;margin:0;padding:28px 20px;line-height:1.6}
.wrap{max-width:680px;margin:0 auto}
h1{font-size:20px;margin:0 0 6px}
.sub{color:#9aa0a6;font-size:14px;margin:0 0 22px}
.box{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:16px;margin-bottom:16px}
label{display:block;font-size:12px;color:#9aa0a6;margin-bottom:8px;letter-spacing:.5px}
code{display:block;background:#0b0d11;border:1px solid #2a2f3a;border-radius:8px;
padding:12px;font-size:13px;word-break:break-all;user-select:all;font-family:ui-monospace,Menlo,monospace}
button{margin-top:12px;background:#3b82f6;color:#fff;border:0;border-radius:8px;
padding:10px 18px;font-size:14px;cursor:pointer;font-weight:600}
button:hover{background:#2563eb}
.meta{font-size:13px;color:#9aa0a6;margin-top:6px}
.ok{color:#4ade80;font-weight:600}
.err{color:#f87171;font-weight:600}
pre{background:#0b0d11;border:1px solid #2a2f3a;border-radius:8px;padding:12px;
font-size:12px;overflow:auto;white-space:pre-wrap;word-break:break-word}
a{color:#60a5fa}
</style></head><body><div class="wrap">
<h1>Threads 授權</h1>
<p class="sub">把下面這段 code 複製給秘書（@iHermes_Secretary_bot），或直接截圖這頁。</p>
${
  hasCode
    ? `<div class="box">
<label>AUTHORIZATION CODE（完整複製這行）</label>
<code id="c">${code}</code>
<button onclick="navigator.clipboard.writeText(document.getElementById('c').textContent).then(()=>{this.textContent='✅ 已複製'})">複製 code</button>
<p class="meta">code 只能用一次，有效期 1 小時。授權完成後請立刻給秘書。</p>
</div>`
    : `<div class="box">
<label>沒有收到 AUTHORIZATION CODE</label>
<p class="meta">${
  error
    ? `Meta 回傳錯誤：${(errorDescription ?? error).replace(/</g, '&lt;')}`
    : '這個網址沒有帶 ?code= 參數。'
}</p>
<p class="meta">請確認授權流程有走完，並把瀏覽器網址列整串複製給秘書。</p>
</div>`
}
</div>
</body></html>`;
    return new NextResponse(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // ── JSON 模式（給腳本 / 診斷用）──
  if (error) {
    return NextResponse.json(
      { ok: false, error: errorDescription ?? error },
      { status: 400 }
    );
  }

  if (!code) {
    return NextResponse.json(
      {
        ok: false,
        error: '缺少授權 code',
        hint: '請確認網址列有 ?code=... —— 若沒有，代表授權未完成（未登入 Threads 或未同意授權）',
      },
      { status: 400 }
    );
  }

  // 2.5 診斷：把 code 的「長度 + 前綴」回傳（不完整外洩，但足以讓人確認拿對了）
  //
  // ⚠️ 2026-12-25：Isaac 回報「授權後的 code 找不到」。
  //    原因是這支 route 回的是 JSON，code 本身在瀏覽器網址列裡（?code=...），
  //    頁面上不會顯示 → 他以為失敗了。
  //    這裡補上診斷欄位，讓「code 有沒有進來」一眼可見。
  const codeHint = {
    code_len: code.length,
    code_prefix: code.slice(0, 8),
    code_suffix: code.slice(-4),
  };

  // 3. 交換 Token
  const result = await exchangeOAuthCode(code);

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        ...codeHint,
        hint: 'code 有進來但交換失敗。若錯誤是「缺少必要的環境變數」→ Vercel 沒設 FB_APP_ID/FB_APP_SECRET。若是 invalid client secret → Threads App Secret 不對。',
      },
      { status: 400 }
    );
  }

  // 4. 持久化 Threads 憑證
  //
  // ⚠️ 2026-12-25 新增：原本這裡直接回應就把 token 丟了，
  //    dispatcher 的排程永遠拿不到可用 token。
  //    現在寫進本機 secrets 檔（權限 600）。
  //
  //    寫入失敗不影響授權本身 —— 仍然回 ok，但要告訴 Isaac 寫入沒成功。
  let saved = false;
  let saveError: string | undefined;

  if (result.threadsId) {
    const r = saveThreadsCredential({
      threadsUserId: result.threadsId,
      threadsAccessToken: result.threadsToken,
    });
    saved = r.ok;
    if (!r.ok) saveError = r.error;
  }

  // 5. 回傳結果（絕對不要回傳 token）
  return NextResponse.json({
    ok: true,
    page_id: result.pageId,
    threads_id: result.threadsId,
    has_page_token: !!result.pageToken,
    has_threads_token: !!result.threadsToken,
    credential_saved: saved,
    ...(saveError ? { save_error: saveError } : {}),
  });
}
