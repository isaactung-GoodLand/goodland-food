/**
 * Threads 回覆鏈（自回串加速）
 *
 * ⭐ 2026-12-26：實作爆款策略的「發布後 90 秒自回串」+「30 分鐘後再回一則」。
 *
 * 策略來源（2026-12-25 研究，workspace/threads-viral-playbook.md）：
 *   - §2.3 自回串：發文後 **90 秒內**自己回一則，是最乾淨的加速手段
 *         （理由：增加停留時間 + 讓系統判定該內容正在引發深度討論）
 *   - §6 實戰節奏：發文後前 30 分鐘守著回留言，每則都回
 *   - §2.2 留言權重最高（Repost > 引用 > 留言 > 按讚），且留言要 > 8 字才有意義
 *
 * Isaac 的要求：
 *   1. 回覆內容以**文青風**的敘說方式
 *   2. 第一句用**問句**鉤住觀眾
 *   3. 全文**第一人稱**
 *
 * ⚠️ 安全閘門（沿用既有紅線）：
 *   - 這裡只建立 **draft**（status='draft'），一律要人工核准
 *   - 回覆 job 的 scheduled_for 設為 NULL → 不會被一般排程誤發
 *     （真正的「該發時間」由 claimDue 用「主貼 published_at + delay」算）
 *   - 主貼沒發布 → 回覆不會被取件（claimDue 的 EXISTS 條件）
 */

import { createDraft, type CreateDraftInput } from '@/lib/social/queue';
import { buildReplyText, type ReplyRole } from '@/lib/social/reply-copy';

/**
 * 回覆的延遲設定。
 *
 * 90 秒 = playbook §2.3 的自回串（串深度翻倍）
 * 30 分鐘 = playbook §6「前 30 分鐘守著回留言」的節奏
 */
export const REPLY_CHAIN_PLAN = [
  {
    /** 相對主貼發布的延遲（秒） */
    afterSeconds: 90,
    /** 文案角色 → 決定用哪組模板 */
    role: 'supplement' as ReplyRole,
    /** 這一則在做什麼（記錄用） */
    purpose: '發布後 90 秒自回串：補充主文沒說完的那一段',
  },
  {
    afterSeconds: 1800,
    role: 'reflect' as ReplyRole,
    purpose: '發布後 30 分鐘：換個角度重述，留一個可接的點',
  },
] as const;

/**
 * 建立一則回覆的 job（draft 狀態，要人工核准）。
 *
 * @param parentJobId 主貼 job id
 * @param parentCaption 主貼的**乾淨**文字（已剝掉 [TH] marker）
 * @param base        主貼的建立參數（platform / target / media）
 */
export async function createReplyJob(
  parentJobId: number,
  parentCaption: string,
  plan: (typeof REPLY_CHAIN_PLAN)[number],
  base: Pick<
    CreateDraftInput,
    'platform' | 'target_account_id' | 'media_path' | 'media_url'
  >
) {
  // 用 parentJobId + afterSeconds 當 seed → 同一則主貼的同一個時機永遠是同一段文案
  const { text, templateId } = buildReplyText(
    parentCaption,
    plan.role,
    parentJobId + plan.afterSeconds
  );

  const job = await createDraft({
    platform: base.platform,
    target_account_id: base.target_account_id,
    media_path: base.media_path ?? null,
    media_url: base.media_url ?? null,
    // ⚠️ 回覆不帶圖（Threads 回覆可純文字；playbook 也說「不需配圖」）
    media_urls: null,
    qr_code_url: null,
    content_type: 'reply',
    caption: text,
    reply_to_job_id: parentJobId,
    reply_after_seconds: plan.afterSeconds,
    reply_style: plan.role,
  });

  return { job, text, templateId, purpose: plan.purpose };
}

/**
 * 為一則主貼建立整條回覆鏈。
 *
 * @returns 建立的回覆 job 陣列
 */
export async function createReplyChain(
  parentJobId: number,
  parentCaption: string,
  base: Pick<
    CreateDraftInput,
    'platform' | 'target_account_id' | 'media_path' | 'media_url'
  >
): Promise<
  Array<{
    jobId: number;
    afterSeconds: number;
    role: ReplyRole;
    templateId: string;
    text: string;
    purpose: string;
  }>
> {
  const out: Array<{
    jobId: number;
    afterSeconds: number;
    role: ReplyRole;
    templateId: string;
    text: string;
    purpose: string;
  }> = [];

  for (const plan of REPLY_CHAIN_PLAN) {
    try {
      const r = await createReplyJob(parentJobId, parentCaption, plan, base);
      out.push({
        jobId: r.job.id,
        afterSeconds: plan.afterSeconds,
        role: plan.role,
        templateId: r.templateId,
        text: r.text,
        purpose: r.purpose,
      });
    } catch (e) {
      // ⚠️ 單則回覆建立失敗不該讓主貼失敗 —— 只記錄並繼續
      console.error(
        `[reply-chain] 建立回覆失敗（+${plan.afterSeconds}s, job ${parentJobId}）: ${String(e)}`
      );
    }
  }

  return out;
}
