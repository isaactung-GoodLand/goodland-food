/**
 * Threads 憑證持久化
 *
 * 為什麼需要這個
 * --------------
 * OAuth callback 換到 token 之後，如果只是回應給瀏覽器，token 就丟了 ——
 * 下次要發文還得重新授權一次。這個模組把 Threads 的帳號 id 與 access token
 * 寫回本機的 secrets 檔案，讓 dispatcher 的排程能直接用。
 *
 * ⚠️ 安全紅線
 *   - 任何 token 值都**不可**出現在 stdout / log / 錯誤訊息裡。
 *     只能出現「已寫入」「缺少欄位名」這類不含值的狀態。
 *   - 寫入後檔案權限必須是 600。
 *   - 寫入時保留檔內既有的所有變數與註解，只動目標變數。
 *
 * 目標變數名（dispatcher 兩個都支援，取其一即可）：
 *   META_THREADS_ID   ← 與 THREADS_USER_ID 等價
 *   THREADS_ACCESS_TOKEN ← token
 */

import fs from 'node:fs';
import path from 'node:path';

/** 預設的 secrets 檔位置（可用環境變數覆寫，方便測試） */
export const DEFAULT_SECRETS_PATH =
  process.env.SECRETS_ENV_PATH ?? '/home/ihermes/goodland-food/secrets/social.env';

/** 目標變數名 */
export const THREADS_ID_KEY = 'META_THREADS_ID';
export const THREADS_TOKEN_KEY = 'THREADS_ACCESS_TOKEN';

export interface SaveThreadsCredentialInput {
  /** Threads 帳號 id（不是 Page id） */
  threadsUserId?: string | null;
  /** Threads access token */
  threadsAccessToken?: string | null;
  /** 目標檔案（預設 DEFAULT_SECRETS_PATH） */
  targetFile?: string;
}

export interface SaveResult {
  ok: boolean;
  /** 已寫入的變數名（不含值） */
  written: string[];
  /** 目標檔路徑 */
  file: string;
  error?: string;
}

/**
 * 讀取 env 檔裡的單一變數值。
 *
 * 找不到、或值是空的 → 回 null。
 * 支援 `KEY=value`、`export KEY=value`、引號包覆的值。
 */
export function readEnvValue(
  file: string,
  key: string,
): string | null {
  try {
    const content = fs.readFileSync(file, 'utf-8');
    const re = new RegExp(
      `^\\s*(?:export\\s+)?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(.*)$`,
      'm'
    );
    const m = content.match(re);
    if (!m) return null;
    let v = m[1].trim();
    // 去掉行尾註解（僅當 value 沒被引號包覆時）
    if (!/^["']/.test(v)) {
      const c = v.indexOf(' #');
      if (c >= 0) v = v.slice(0, c).trim();
    }
    // 去掉引號
    v = v.replace(/^["']/, '').replace(/["']$/, '').trim();
    return v === '' ? null : v;
  } catch {
    return null;
  }
}

/**
 * 把 Threads 憑證寫進 env 檔。
 *
 * 只更新/追加 THREADS_ID_KEY 與 THREADS_TOKEN_KEY，
 * 檔內其他變數與註解原樣保留。寫入後 chmod 600。
 */
export function saveThreadsCredential(
  input: SaveThreadsCredentialInput
): SaveResult {
  const file = input.targetFile ?? DEFAULT_SECRETS_PATH;
  const id = input.threadsUserId?.trim() ?? '';
  const token = input.threadsAccessToken?.trim() ?? '';

  // ── 必要參數檢查（錯誤訊息只講變數名，不講值）──
  const missing: string[] = [];
  if (!id) missing.push(THREADS_ID_KEY);
  if (!token) missing.push(THREADS_TOKEN_KEY);
  if (missing.length > 0) {
    return {
      ok: false,
      written: [],
      file,
      error: `缺少必要參數：${missing.join('、')}`,
    };
  }

  try {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf-8');
    } catch {
      // 檔案不存在 → 從空白開始
      content = '';
    }

    const updates: Record<string, string> = {
      [THREADS_ID_KEY]: id,
      [THREADS_TOKEN_KEY]: token,
    };

    const written: string[] = [];
    let next = content;
    if (next.length > 0 && !next.endsWith('\n')) next += '\n';

    for (const [key, value] of Object.entries(updates)) {
      const line = `${key}=${value}`;
      // 既有行 → 就地取代；沒有 → 附加到檔尾
      const re = new RegExp(
        `^\\s*(?:export\\s+)?${key}\\s*=.*$`,
        'm'
      );
      if (re.test(next)) {
        next = next.replace(re, line);
      } else {
        next += `${line}\n`;
      }
      written.push(key);
    }

    // 確保目錄存在
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next, { mode: 0o600 });
    // writeFile 的 mode 只影響新建檔案 → 明確再 chmod 一次
    fs.chmodSync(file, 0o600);

    return { ok: true, written, file };
  } catch (e) {
    return {
      ok: false,
      written: [],
      file,
      error: `寫入失敗：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
