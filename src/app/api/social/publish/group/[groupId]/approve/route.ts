/**
 * 內容群組核准 API — 三平台勾選、一次核准
 *
 * 路由：POST /api/social/publish/group/<groupId>/approve
 *
 * ⭐ 2026-12-27 Isaac：
 *   「能不能則貼文用在三個平台，如果可以請把三個平台做成勾選來選擇就好了，
 *     不用同一個內容被核准三次」
 *
 * body：
 *   {
 *     platforms: ["threads", "facebook", "instagram"],   // 勾選的平台
 *     scheduled_for?: "2026-12-28T04:00:00.000Z"       // 可選，不給就不排時間
 *   }
 *
 * ⚠️ 安全閘門（與單筆核准相同）：
 *   - 每個 job 都要通過 validateForApproval（IG 沒媒體會被擋）
 *   - 只處理 draft / rejected 的 job
 *   - 回覆鏈不參與（由主貼核准時連帶處理）
 */

import { NextRequest } from 'next/server';
import {
  approveGroup,
  ensureAndApproveReplyChain,
  listGroupJobs,
  validateForApproval,
} from '@/lib/social/queue';
import { isAdminAuthorized } from '@/lib/social/publish-auth';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ groupId: string }> }
) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { groupId } = await params;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'bad json' }, { status: 400 });
  }

  const platforms = Array.isArray(body?.platforms)
    ? body.platforms.filter((p: unknown): p is string => typeof p === 'string')
    : [];
  if (platforms.length === 0) {
    return Response.json(
      { error: '請至少勾選一個平台' },
      { status: 400 }
    );
  }

  let scheduledFor: Date | null = null;
  if (body?.scheduled_for) {
    scheduledFor = new Date(body.scheduled_for);
    if (Number.isNaN(scheduledFor.getTime())) {
      return Response.json({ error: '排定時間格式無效' }, { status: 400 });
    }
  }

  try {
    const jobs = await listGroupJobs(groupId);
    if (jobs.length === 0) {
      return Response.json(
        { error: `找不到內容群組 ${groupId}` },
        { status: 404 }
      );
    }

    // ── 群組核准 ──
    const result = await approveGroup(groupId, platforms, scheduledFor);

    // ── 回覆鏈連帶核准 ──
    // ⚠️ 2026-12-28 修正：這裡**只能**呼叫 approveReplyChain()，
    //    不能呼叫 approveWithReplies()。
    //
    //    原因：approveGroup() 已經把主貼改成 approved，
    //    → approveWithReplies() 會再呼叫 approve() → 主貼已是 approved
    //    → approve() 的 WHERE 只撈 draft/rejected → 回傳 0 列 → throw
    //    → 整個 route catch → 回 409 → 前端顯示紅色錯誤框
    //    → 但**前面幾筆其實已經核准並排定成功了**
    //    → Isaac 看到「核準沒成功，但排程已經有出現了」。
    //
    // 🔴 2026-12-29 修正：**已核准的主貼也要補跑回覆鏈**
    //   實測事故：IG 的兩則自回覆（#5284/#5285）被人工退回（rejected），
    //   主貼 #5283 後來核准了 → 當時只撈 draft → 撈不到 → 自回覆永遠卡住
    //   → 現在 approveReplyChain 撈 draft + rejected，
    //     所以「先前已核准」的主貼也要再跑一次 ensureAndApproveReplyChain
    //     （它只動回覆鏈、不碰主貼 → 不會重複核准主貼）
    let replyCount = 0;
    // 🔴 2026-12-29：本次核准的**和**先前已核准的，都要補跑回覆鏈
    //   實測事故：IG 的兩則自回覆（#5284/#5285）被人工退回（rejected），
    //   主貼 #5283 後來核准了 → 當時只撈 draft → 撈不到 → 自回覆永遠卡住
    //   → ensureAndApproveReplyChain 只動回覆鏈、不碰主貼 → 可以安全地重跑
    const replyTargets = [
      ...result.results
        .filter((r) => r.ok)
        .map((r) => r.id),
      ...(result.alreadyApproved ?? []).map((r) => r.id),
    ];
    for (const mainId of replyTargets) {
      const mainJob = jobs.find((j) => j.id === mainId);
      if (mainJob?.reply_to_job_id) continue;
      const replyIds = await ensureAndApproveReplyChain(mainId);
      replyCount += replyIds.length;
    }

    const failed = result.results.filter((r) => !r.ok);
    // 🔴 2026-12-29：「早就核准」不算失敗
    //   實測事故：畫面顯示「已核准 0 則」→ Isaac 以為核准失敗
    //   但其實是這批他上一輪就核准過了 → 現在要明確區分三種結果：
    //     ① 本次核准成功
    //     ② 先前已核准（不是錯誤）
    //     ③ 真的被擋（才算失敗）
    const alreadyApproved = result.alreadyApproved ?? [];

    return Response.json({
      ok: failed.length === 0,
      approved: result.approved,
      skipped: result.skipped,
      approvedReplies: replyCount,
      alreadyApproved: alreadyApproved.length,
      alreadyApprovedList: alreadyApproved,
      results: result.results,
      // ⚠️ 部分失敗要回 207 → 前端要能區分「全成功」與「部分失敗」
      ...(failed.length > 0
        ? { error: failed.map((f) => `#${f.id} ${f.platform}: ${f.reason}`).join('；') }
        : {}),
    });
  } catch (e) {
    console.error(`[social/publish] group approve ${groupId} 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 409 });
  }
}
