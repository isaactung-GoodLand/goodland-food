/**
 * 社群發布 dispatcher 的 cron runner。
 *
 * 由 /home/ihermes/goodland-food/scripts/social_dispatch.py 呼叫。
 * 直接 import dispatcher，不經 HTTP → 不需要 ADMIN_API_KEY。
 *
 * ⚠️ 這個檔案在 gf-src 內但**不是** Next.js app 的一部分，
 *    所以不能用 Next 的 runtime 慣例；它就是一支 plain script。
 *
 * 輸出：stdout 只有一行 JSON，給外層 python 解析。
 */

import { dispatchPublishes } from '@/lib/social/dispatcher';
import { queueSize } from '@/lib/social/queue';

/** 一次最多處理幾筆。cron 每 15 分鐘跑一次，不需要太多。 */
const LIMIT = 10;

async function main() {
  const summary = await dispatchPublishes({ limit: LIMIT });

  const queue = {
    draft: await queueSize('draft'),
    approved: await queueSize('approved'),
    publishing: await queueSize('publishing'),
    published: await queueSize('published'),
    needs_review: await queueSize('needs_review'),
  };

  const payload = {
    ok: true,
    claimed: summary.claimed,
    published: summary.published,
    failed: summary.failed,
    needs_review: summary.needsReview,
    queue,
    // 只帶錯誤摘要，不帶完整錯誤字串（可能含 token）
    errors: summary.results
      .filter((r) => !r.ok && r.error)
      .slice(0, 5)
      .map((r) => ({ id: r.id, platform: r.platform, error: String(r.error).slice(0, 200) })),
  };

  process.stdout.write(JSON.stringify(payload) + '\n');
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stdout.write(JSON.stringify({ ok: false, error: message.slice(0, 300) }) + '\n');
  process.exitCode = 1;
});
