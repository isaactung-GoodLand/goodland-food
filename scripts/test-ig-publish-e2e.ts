/**
 * IG 發布端到端實測（2026-12-26）
 *
 * 用正式的 publishInstagramFeed() 發一次 → 驗證回傳的 permalink 真的能開。
 * ⚠️ 這會實際發布一則貼文到 @goodland.food（Isaac 自己的 IG）。
 *    這是 Isaac 要求的「貼文傳送之後必須檢查」的實測。
 *
 * 用法：npx tsx scripts/test-ig-publish-e2e.ts
 */

import fs from 'node:fs';
import { publishInstagramFeed } from '@/lib/social/publish-instagram-feed';

const SECRETS = '/home/ihermes/goodland-food/secrets/social.env';

function loadEnvFile(path: string): void {
  try {
    for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  } catch {
    /* 沒就沒了 */
  }
}

async function main() {
  loadEnvFile(SECRETS);

  const igUserId = process.env.META_IG_ID ?? process.env.IG_ACCOUNT_ID ?? '';
  const token = process.env.META_IG_TOKEN ?? process.env.FB_PAGE_ACCESS_TOKEN ?? '';

  if (!igUserId || !token) {
    console.log('❌ 缺少 META_IG_ID 或 META_IG_TOKEN');
    process.exitCode = 1;
    return;
  }

  const caption = `【實測貼文】IG API 端對端測試 ${new Date().toISOString().slice(0, 16)} UTC

這是自動發布測試，驗證圖片、中文與 LINE 尾巴都正確送出。

加LINE了解更多：https://lin.ee/hGCeV0A

#三點三 #甘田食品 #發布測試`;

  const res = await publishInstagramFeed({
    igUserId,
    token,
    imageUrls: ['https://goodland-food.vercel.app/threads/family_products_2027.jpg'],
    caption,
  });

  console.log('\n=== 結果 ===');
  console.log(JSON.stringify(res, null, 2).slice(0, 2000));

  if (res.ok && res.permalink) {
    // 驗證 permalink 真的能開
    const check = await fetch(res.permalink, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
    });
    console.log(`\npermalink HTTP: ${check.status}`);
    console.log(`permalink: ${res.permalink}`);
  }
}

main().catch((e) => {
  console.log(`❌ ${String(e).slice(0, 600)}`);
  process.exitCode = 1;
});
