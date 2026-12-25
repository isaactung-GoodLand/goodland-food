/**
 * 把 Threads 憑證寫進本機設定檔（CLI）
 *
 * 用途：使用者在自己電腦上跑一次，就不必再回呼伺服器。
 *   —— 或者伺服器上的 secrets 檔在別的機器，用這個把值帶過去。
 *
 * 用法：
 *   # 從引數
 *   npx tsx scripts/save-threads-credential.ts --id <THREADS_ID> --token <TOKEN>
 *
 *   # 從環境變數（值不出現在 shell history）
 *   THREADS_ID=... THREADS_TOKEN=... npx tsx scripts/save-threads-credential.ts
 *
 * ⚠️ 這支腳本**不會**印出 token 值 —— 只印變數名與成功/失敗。
 *    但引數模式會讓 token 出現在 shell history 與 ps 輸出裡 → 建議用環境變數模式。
 */

import {
  saveThreadsCredential,
  readEnvValue,
  THREADS_ID_KEY,
  THREADS_TOKEN_KEY,
  DEFAULT_SECRETS_PATH,
} from '@/lib/social/credential-store';

function arg(name: string): string | null {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const inline = process.argv.find((a) => a.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

async function main(): Promise<number> {
  const threadsId = arg('--id') ?? process.env.THREADS_ID ?? '';
  const threadsToken = arg('--token') ?? process.env.THREADS_TOKEN ?? '';
  const targetFile = arg('--file') ?? process.env.SECRETS_ENV_PATH ?? DEFAULT_SECRETS_PATH;

  if (!threadsId || !threadsToken) {
    console.log('用法：');
    console.log('  npx tsx scripts/save-threads-credential.ts --id <THREADS_ID> --token <TOKEN>');
    console.log('  或：THREADS_ID=... THREADS_TOKEN=... npx tsx scripts/save-threads-credential.ts');
    console.log('');
    console.log('❌ 缺少必要參數');
    return 1;
  }

  const r = saveThreadsCredential({
    threadsUserId: threadsId,
    threadsAccessToken: threadsToken,
    targetFile,
  });

  if (!r.ok) {
    console.log(`❌ 寫入失敗：${r.error}`);
    return 1;
  }

  console.log('✅ 已寫入（值不顯示）');
  for (const key of r.written) {
    console.log(`   - ${key}`);
  }
  console.log(`   檔案：${r.file}`);

  // 驗證：讀回來確認有值（只報長度）
  for (const key of r.written) {
    const v = readEnvValue(r.file, key);
    console.log(`   驗證 ${key}：${v ? `有值 (len=${v.length})` : '讀不到'}`);
  }

  console.log('');
  console.log('下一步：');
  console.log('  1. 確認 Threads 權限已生效（體檢）');
  console.log('  2. 實測發一則：npx tsx scripts/threads-test-publish.ts');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`❌ 未預期的錯誤：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
