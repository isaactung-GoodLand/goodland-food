import { NextRequest, NextResponse } from 'next/server';
import { exchangeOAuthCode } from '@/lib/social/oauth-callback';
import { saveThreadsCredential } from '@/lib/social/credential-store';
// ⭐ 2026-12-26：把憑證寫進 Neon DB → dispatcher 直接讀，點一次授權就通
import { saveSocialCredential } from '@/lib/social/credential-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * HTML 跳脫（防止 Meta 傳來的錯誤訊息注入 script）。
 */
function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface PageBlock {
  label: string;
  body: string;
  meta?: string;
}

/**
 * 產生授權結果頁面。
 *
 * ⚠️ 這裡**只顯示狀態**，絕不顯示 token 值（安全紅線）。
 */
function htmlPage(params: {
  title: string;
  ok: boolean | null;
  blocks: PageBlock[];
}): NextResponse {
  const { title, ok, blocks } = params;
  const badge =
    ok === null
      ? '<span style="color:#9aa0a6">ℹ️</span>'
      : ok
        ? '<span style="color:#4ade80">✅</span>'
        : '<span style="color:#f87171">❌</span>';

  const bodyHtml = blocks
    .map(
      (b) => `<div class="box">
<label>${escapeHtml(b.label)}</label>
<pre>${escapeHtml(b.body)}</pre>
${b.meta ? `<p class="meta">${escapeHtml(b.meta)}</p>` : ''}
</div>`
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}｜甘田</title>
<style>
body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;
background:#0f1115;color:#e8eaed;margin:0;padding:28px 20px;line-height:1.6}
.wrap{max-width:680px;margin:0 auto}
h1{font-size:20px;margin:0 0 6px}
.sub{color:#9aa0a6;font-size:14px;margin:0 0 22px}
.box{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:16px;margin-bottom:16px}
label{display:block;font-size:12px;color:#9aa0a6;margin-bottom:8px;letter-spacing:.5px}
.meta{font-size:13px;color:#9aa0a6;margin-top:6px}
pre{background:#0b0d11;border:1px solid #2a2f3a;border-radius:8px;padding:12px;
font-size:12px;overflow:auto;white-space:pre-wrap;word-break:break-word;margin:0}
</style></head><body><div class="wrap">
<h1>${badge} ${escapeHtml(title)}</h1>
<p class="sub">甘田食品科技 · Meta 社群發布權限</p>
${bodyHtml}
</div></body></html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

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

  /**
   * ⭐⭐⭐ 2026-12-26：`state` 帶「用哪個 config_id 換 token」。
   *
   * 為什麼需要：
   *   Facebook Login for Business 的每個 use case configuration 有自己的 config_id，
   *   而**換 token 時必須帶對應的那一個**，帶錯就回 Invalid Scopes。
   *
   *   實測：
   *     - FB 組態 1829955018303035 → pages_show_list / pages_read_engagement / pages_manage_posts
   *     - IG 組態 1076736232106776 → instagram_basic / instagram_content_publish / ...
   *
   *   → 所以授權網址要帶 `state=<purpose>`，callback 依 purpose 選對 config_id。
   *
   * ⚠️ 沒帶 state 或帶了不認得的 → 退回「兩個都試」���保持舊流程相容。
   */
  const statePurpose = (searchParams.get('state') ?? '').trim().toLowerCase();
  const configPurpose: 'facebook' | 'instagram' | 'threads' | null =
    statePurpose === 'facebook' ||
    statePurpose === 'instagram' ||
    statePurpose === 'threads'
      ? statePurpose
      : null;

  // ⭐⭐⭐ 2026-12-26 大改版：自動完成整條流程。
  //
  // 原本的設計是「把 code 顯示在頁面上 → Isaac 複製給秘書 → 秘書換 token」。
  // 問題：
  //   1. code 只能用一次 → 中間任何一步失敗就整個作廢（2026-12-26 實際踩到）
  //   2. Isaac 要手動貼一次 → 多此一舉
  //   3. Vercel 端沒有 FB_APP_ID/SECRET → 根本換不了 token
  //
  // 現在改成：
  //   收到 code → 伺服器端換 token → 驗 scope → 取粉專/IG/Threads 帳號
  //   → 全部寫進 Neon DB → dispatcher 直接讀 → 從此不需要再貼 code
  //
  // ⚠️ Meta 後台會「抓取（fetch）」redirect URI 來驗證 HTTPS 可用性，
  //    所以這支 route 必須「不管有沒有 code」都回 200。
  //
  // ⚠️ token 值**不可**出現在頁面或 API 回應裡（安全紅線）。
  if (mode !== 'json') {
    // ── 情況 A：有 code → 直接換 token 並寫入 DB ──
    if (code && !error) {
      const result = await exchangeOAuthCode(code, configPurpose);

      if (!result.ok) {
        return htmlPage({
          title: 'Meta 授權未完成',
          ok: false,
          blocks: [
            {
              label: 'Token 交換失敗',
              body: escapeHtml(result.error),
              meta: '這通常是 redirect_uri 不符、或 App 缺少對應權限。請把這段訊息回報給秘書。',
            },
          ],
        });
      }

      // ── 寫入 DB ──
      const expiresAtIso =
        result.expiresAt && result.expiresAt > 0
          ? new Date(result.expiresAt * 1000).toISOString()
          : null;

      const saved: string[] = [];
      const failed: string[] = [];

      // Facebook：存「所有可管理的粉專」，不只是第一個
      for (const p of result.managedPages) {
        if (!p.accessToken) continue;
        const r = await saveSocialCredential({
          platform: 'facebook',
          purpose: 'publish',
          accountId: p.id,
          accountName: p.name,
          accessToken: p.accessToken,
          expiresAt: expiresAtIso,
          scopes: result.scopes,
        });
        (r.ok ? saved : failed).push(`FB ${p.name ?? p.id}`);
      }

      // Instagram：IG 專業帳號的數字 ID + user token
      // ⚠️ IG 要用 user token（或 SYSTEM_USER token），不是 Page token
      if (result.igId) {
        const r = await saveSocialCredential({
          platform: 'instagram',
          purpose: 'publish',
          accountId: result.igId,
          accountName: result.igName,
          accessToken: result.token,
          expiresAt: expiresAtIso,
          scopes: result.scopes,
        });
        (r.ok ? saved : failed).push(`IG ${result.igName ?? result.igId}`);
      }

      // Threads：Threads 專屬 token（long-lived）
      if (result.threadsId && result.threadsToken) {
        const r = await saveSocialCredential({
          platform: 'threads',
          purpose: 'publish',
          accountId: result.threadsId,
          accountName: null,
          accessToken: result.threadsToken,
          expiresAt: null,
          scopes: result.scopes,
        });
        (r.ok ? saved : failed).push(`Threads ${result.threadsId}`);
      }

      // 同時寫本機 secrets 檔（既有行為，保留）
      if (result.threadsId) {
        const r = saveThreadsCredential({
          threadsUserId: result.threadsId,
          threadsAccessToken: result.threadsToken,
        });
        if (!r.ok) {
          // 不視為致命（DB 已有）
        }
      }

      const hasFb = saved.some((s) => s.startsWith('FB'));
      const hasIg = saved.some((s) => s.startsWith('IG'));
      const hasTh = saved.some((s) => s.startsWith('Threads'));

      return htmlPage({
        title: 'Meta 授權完成',
        ok: saved.length > 0,
        blocks: [
          {
            label: '已自動完成',
            body: [
              hasFb ? '✅ Facebook 粉專權限已生效' : '⚠️ Facebook 粉專：未取到',
              hasIg ? '✅ Instagram 發布權限已生效' : '⚠️ Instagram：未取到（可能沒勾 IG 權限）',
              hasTh ? '✅ Threads 已生效' : '⚠️ Threads：未取到',
            ].join('\n'),
            meta:
              '這些權限已寫進甘田的資料庫，排程會直接使用，不需要再把 code 貼給秘書。',
          },
          ...(failed.length > 0
            ? [
                {
                  label: '部分寫入失敗',
                  body: failed.join('\n'),
                  meta: '請回報秘書。',
                },
              ]
            : []),
          ...(result.managedPagesError
            ? [
                {
                  label: '⚠️ 取不到粉專的原因',
                  body: result.managedPagesError,
                  meta:
                    '權限已拿到，但讀不到粉專清單 —— 這是程式端的呼叫問題，請回報秘書。',
                },
              ]
            : []),
          {
            label: '已取得的權限',
            body: result.scopes?.length
              ? result.scopes.join('\n')
              : '（讀不到 scope 清單）',
            meta: '這是 Meta 回報的權限範圍。',
          },
        ],
      });
    }

    // ── 情況 B：沒有 code（Meta 後台抓網址驗證、或使用者直接開）──
    return htmlPage({
      title: 'Meta 授權',
      ok: null,
      blocks: [
        {
          label: '這支網址是 OAuth 回呼端點',
          body: error
            ? `Meta 回傳錯誤：${escapeHtml(errorDescription ?? error)}`
            : '沒有帶 ?code= 參數 —— 這是正常的（Meta 後台驗證網址時就會這樣）。',
          meta: '要開始授權請開啟：/api/social/oauth/start/facebook',
        },
      ],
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

  // ── 4. 交換 Token ──
  const result = await exchangeOAuthCode(code, configPurpose);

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
