/**
 * 社群發布「目標帳號」單一事實來源
 *
 * ⭐ 2026-12-26 新增。
 *
 * 問題背景
 * --------
 * 「FB / IG / Threads 的貼文會發到哪裡？」這個問題原本沒有明確答案，
 * 因為規則散在兩個地方：
 *   - `dispatcher.ts` 的 `ACCOUNT_ENV`（環境變數 fallback 鏈）
 *   - DB 每筆 job 的 `target_account_id` 欄位（優先）
 *
 * 而且環境變數**沒有值**的時候，dispatcher 會回 null → needs_review，
 * 但「為什麼」要等到看 DB 的 last_error 才知道。
 *
 * 這個模組把規則集中成一份，並提供：
 *   1. `resolveTargetAccount()` —— 程式端唯一要呼叫的函式
 *   2. `describeTargetAccount()` —— 產生可存進 DB 的說明字串
 *   3. `PLATFORM_TARGET_SPEC` —— 每個平台的「目標是什麼種類的 id」對照表
 *
 * 判定順序（唯一、不可繞過）
 * ----------------------
 *   1. job 自己的 `target_account_id`（DB 欄位）→ **優先**
 *   2. 環境變數 fallback 鏈 → 依平台不同
 *   3. 兩邊都沒有 → 回 null → dispatcher 轉 needs_review
 *   4. 得到的值是佔位字串（PENDING_ 等）→ 同樣擋下
 *
 * ⚠️ 為什麼 job 自帶的 id 優先？
 *    因為同一個 App 可能有多個粉專／IG／Threads 帳號，
 *    每筆 job 要能獨立指定發到哪一個。環境變數只是「預設值」。
 */

/** 支援的平台 */
export type SocialPlatform = 'facebook' | 'instagram' | 'threads';

/**
 * 環境變數的最小介面。
 *
 * ⚠️ 不用 `NodeJS.ProcessEnv` —— 那個型別把 `NODE_ENV` 標成必填，
 *    測試要注入 `{}` 時會被 TS 擋。用最小介面好測得多。
 */
export type EnvLike = Record<string, string | undefined>;

/**
 * 佔位字串前綴。
 *
 * ⚠️ 必須與 `dispatcher.ts` 的判定完全一致 —— 兩邊不一致會出現
 *    「這裡以為可發、dispatcher 卻擋下」或反過來的漏洞。
 */
export const PLACEHOLDER_PREFIXES = [
  'PENDING_',
  'PLACEHOLDER_',
  'TODO_',
  'TBD_',
] as const;

/**
 * 判斷一個 target id 是不是佔位字串。
 *
 * 佔位字串 = 「還沒設定好真實帳號 id」的暫時值。
 * 對佔位字串發 API 請求 → 產生無意義的錯誤、浪費 attempts。
 */
export function isPlaceholderTarget(target: string | null | undefined): boolean {
  if (!target) return false;
  const t = target.trim();
  if (!t) return false;
  return PLACEHOLDER_PREFIXES.some((p) =>
    t.toUpperCase().startsWith(p.toUpperCase())
  );
}

/**
 * 每個平台的「目標帳號」規格。
 *
 * `idEnvChain` 是環境變數 fallback 鏈（依序取第一個有值的）。
 * `idKind` 說明這個 id 是什麼東西 → 顯示用 + 對帳用。
 */
export interface PlatformTargetSpec {
  /** 目標 id 的種類（顯示用） */
  idKind: string;
  /** 目標 id 的環境變數 fallback 鏈 */
  idEnvChain: readonly string[];
  /** 目標 id 的 token 環境變數 fallback 鏈（發布時用） */
  tokenEnvChain: readonly string[];
  /** 一句話說明這個 id 是什麼 */
  description: string;
}

export const PLATFORM_TARGET_SPEC: Record<
  SocialPlatform,
  PlatformTargetSpec
> = {
  facebook: {
    idKind: 'Facebook Page 數字 ID',
    idEnvChain: ['META_PAGE_ID', 'FB_PAGE_ID'],
    tokenEnvChain: ['META_PAGE_TOKEN', 'FB_PAGE_ACCESS_TOKEN'],
    description:
      '要發到哪個 Facebook 粉專。Page token 必須帶 pages_manage_posts 權限，且該粉專的 tasks 要含 CREATE_CONTENT。',
  },
  instagram: {
    idKind: 'Instagram 專業帳號數字 ID（IG User ID）',
    idEnvChain: ['META_IG_ID', 'IG_ACCOUNT_ID'],
    // ⚠️ 2026-12-26：移掉 FB_PAGE_ACCESS_TOKEN fallback。
    //    IG token 是 SYSTEM_USER 型（scope 只有 instagram_*），
    //    拿它當 FB token 會讓 pages_manage_posts 失效 → 而且會覆蓋掉 FB 的 token。
    tokenEnvChain: ['META_IG_TOKEN'],
    description:
      '要發到哪個 IG 專業帳號。注意：這不是 IG username，也不是 ig_id（那是短 id），要用 IG User ID（長數字，17-18 位）。用 GET /{IG_ID}?fields=username 驗證。',
  },
  threads: {
    idKind: 'Threads user ID',
    idEnvChain: ['META_THREADS_ID', 'THREADS_USER_ID'],
    tokenEnvChain: ['META_THREADS_TOKEN', 'THREADS_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN'],
    description:
      '要發到哪個 Threads 帳號。用 GET graph.threads.com/v1.0/me?fields=id 取得（不是 username）。',
  },
};

/** 解析結果 */
export interface TargetResolution {
  /** 最終要用的 target id（null = 沒解析到） */
  targetId: string | null;
  /** 來源：'job' = DB 欄位、'env' = 環境變數、null = 沒解析到 */
  source: 'job' | 'env' | null;
  /** 來源是環境變數時，是哪一個變數 */
  envVar?: string;
  /** 是不是佔位字串 */
  isPlaceholder: boolean;
  /** 能不能發（false = dispatcher 會轉 needs_review） */
  usable: boolean;
  /** 給人看的說明 */
  reason: string;
}

/**
 * 解析某個 job 的發布目標。
 *
 * @param platform 平台
 * @param jobTargetId job 自己的 target_account_id（DB 欄位）
 * @param env 環境變數（測試時可注入；正式用 process.env）
 */
export function resolveTargetAccount(
  platform: SocialPlatform,
  jobTargetId?: string | null,
  env: EnvLike = process.env
): TargetResolution {
  const spec = PLATFORM_TARGET_SPEC[platform];
  if (!spec) {
    return {
      targetId: null,
      source: null,
      isPlaceholder: false,
      usable: false,
      reason: `未知平台 ${platform}`,
    };
  }

  // ── 1. job 自帶的 id 優先 ──
  const jobId = (jobTargetId ?? '').trim();
  if (jobId) {
    if (isPlaceholderTarget(jobId)) {
      return {
        targetId: jobId,
        source: 'job',
        isPlaceholder: true,
        usable: false,
        reason: `target id 尚未就緒：${spec.idKind} 還是佔位字串 ${jobId} —— 設定好後重新核准`,
      };
    }
    return {
      targetId: jobId,
      source: 'job',
      isPlaceholder: false,
      usable: true,
      reason: `${spec.idKind}（job 自帶）`,
    };
  }

  // ── 2. 環境變數 fallback 鏈 ──
  for (const key of spec.idEnvChain) {
    const v = env[key];
    if (typeof v === 'string' && v.trim() !== '') {
      const trimmed = v.trim();
      if (isPlaceholderTarget(trimmed)) {
        return {
          targetId: trimmed,
          source: 'env',
          envVar: key,
          isPlaceholder: true,
          usable: false,
          reason: `target id 尚未就緒：${spec.idKind}（環境變數 ${key}）還是佔位字串 ${trimmed}`,
        };
      }
      return {
        targetId: trimmed,
        source: 'env',
        envVar: key,
        isPlaceholder: false,
        usable: true,
        reason: `${spec.idKind}（環境變數 ${key}）`,
      };
    }
  }

  // ── 3. 都沒有 ──
  return {
    targetId: null,
    source: null,
    isPlaceholder: false,
    usable: false,
    reason: `缺少 target id（${spec.idKind}）—— job 未指定，環境變數 ${spec.idEnvChain.join(' / ')} 也都沒設定`,
  };
}

/**
 * 產生一段可存進 DB 的「發布目標說明」。
 *
 * 用途：dispatcher 失敗時把原因寫進 `last_error`，
 * 讓人一看就知道「貼文要發到哪、為什麼沒發出去」。
 */
export function describeTargetAccount(
  platform: SocialPlatform,
  jobTargetId?: string | null,
  env: EnvLike = process.env
): string {
  const r = resolveTargetAccount(platform, jobTargetId, env);
  if (!r.usable) return r.reason;
  return r.reason;
}
