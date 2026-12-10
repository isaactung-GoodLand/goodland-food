import { NextRequest, NextResponse } from 'next/server';
import { exchangeOAuthCode } from '@/lib/social/oauth-callback';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Meta OAuth 回呼 API，用來接收授權後的 code
 * 不可要求 admin session
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const error = searchParams.get('error');
  const errorDescription = searchParams.get('error_description');

  // 1. 處理 Facebook 回傳的錯誤
  if (error) {
    return NextResponse.json(
      { ok: false, error: errorDescription ?? error },
      { status: 400 }
    );
  }

  // 2. 處理缺少 code
  if (!code) {
    return NextResponse.json({ ok: false, error: '缺少授權 code' }, { status: 400 });
  }

  // 3. 交換 Token
  const result = await exchangeOAuthCode(code);

  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }

  // 4. 回傳結果（絕對不要回傳 token）
  return NextResponse.json({
    ok: true,
    page_id: result.pageId,
    has_page_token: !!result.pageToken,
  });
}
