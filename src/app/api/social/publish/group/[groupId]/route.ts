/**
 * 內容群組軟關閉 API — 三平台貼文一次刪除
 *
 * 路由：DELETE /api/social/publish/group/<groupId>
 *
 * ⭐ 2026-12-29 Isaac：「對三平台貼文要可以刪除」
 *
 * 為什麼需要
 * ----------
 * 單篇卡片有「刪除」按鈕（走 DELETE /api/social/publish/<id>），
 * 但群組卡片（三平台勾選那張）**完全沒有刪除入口**
 * → 而實測 162 筆草稿裡 117 筆（72%）在群組裡
 * → Isaac 看到的是「一張卡片代表三平台」，卻沒辦法把整組刪掉。
 *
 * ⚠️ 甘田紅線：一律 UPDATE + soft-close，**禁止 DELETE 資料**
 *    → status → 'deleted'，caption / media / 簽章完整保留（可查可稽核）。
 *    → 用 HTTP DELETE 動詞只是表達「從佇列拿掉」。
 *
 * body：{ reason?: string }
 *
 * ⚠️ 哪些可以刪：
 *   - draft / rejected / needs_review → 可刪（還沒真的送出去）
 *   - approved → 可刪（= 取消排程 + 軟關閉）
 *   - publishing / published → **不可刪**（已送出去的歷史）
 *
 * ⚠️ 這裡**不會**發布任何東西。
 */

import { NextRequest } from 'next/server';
import { softDeleteGroup } from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ groupId: string }> }
) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { groupId } = await params;

  let reason = '後台手動刪除（整組）';
  try {
    const body = (await request.json()) as { reason?: string };
    if (typeof body.reason === 'string' && body.reason.trim()) {
      reason = body.reason.trim();
    }
  } catch {
    // 沒有 body → 用預設原因
  }

  try {
    const result = await softDeleteGroup(groupId, reason);
    if (!result.ok) {
      return Response.json(
        {
          error:
            result.results
              .filter((r) => !r.ok)
              .map((r) => `#${r.id} ${r.platform}: ${r.reason ?? '失敗'}`)
              .join('；') || '整組刪除失敗',
          ...result,
        },
        { status: 409 }
      );
    }
    return Response.json({ ...result, reason });
  } catch (e) {
    console.error(`[social/publish] group delete ${groupId} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
