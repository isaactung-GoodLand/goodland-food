'use client';

/**
 * 社群發布草稿審核台（Threads 專用版）
 *
 * 路由：/admin/social
 *
 * 這是「人工核准閘門」的前端。核心安全規則：
 *   - 只有 draft / rejected 的草稿會出現在這裡
 *   - 點「核准」才會把狀態改成 approved，dispatcher 才可能送出去
 *   - 排定時間不得早於當下（後端會擋，前端也擋）
 *
 * ⭐ 2026-12-26 升級：可編輯
 *   - 貼文文字可直接改（textarea），即時顯示字元計數
 *     （Threads 上限 500 字元 —— 2026-12-26 實測確認是 code points，不是 bytes）
 *   - 配圖可「替換」（上傳新圖）、「刪除」、「左右調順序」
 *   - QR Code 固定在最後一張，可單獨替換
 *   - 改完要按「儲存修改」才會寫進 DB；未儲存前不影響核准
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
// ⭐ 2026-12-29：排定時間的合理性檢查（單一事實來源，server + client 共用）
//   → 擋掉「Chrome datetime-local 打字打壞 → 垃圾值寫進正式庫」
import {
  looksLikeValidScheduleInput,
  validateScheduledFor,
} from '@/lib/social/schedule-guard';

interface DraftJob {
  id: number;
  platform: 'facebook' | 'instagram' | 'threads';
  target_account_id: string;
  caption: string;
  /** 實際會發出去的位元組數（已剝掉排程 marker） */
  caption_chars: number;
  /** 該平台文字上限（字元） */
  text_limit: number;
  media_url: string | null;
  media_path: string | null;
  /** 多圖輪播（順序 = 輪播順序） */
  media_urls: string[];
  /** 賣場 QR Code */
  qr_code_url: string | null;
  /**
   * ⭐ 2026-12-28：實際會發出去的**圖片**清單（含 QR，最後一張）。
   *
   * 由後端 `resolveJobMedia()` 算好 → 前端直接用
   * → 顯示跟實際發布**一定一致**（不會各算各的）。
   */
  effective_images: string[];
  /**
   * ⭐ 2026-12-28：影片（不是圖片）。
   *
   * ⚠️ 素材走 `/api/social/media/<id>`（沒有副檔名）
   *    → 前端不能只看副檔名判斷 → 由後端查 DB 給答案。
   */
  effective_video: string | null;
  /** 'culture' | 'product' */
  content_type: string;
  status: string;
  scheduled_for: string | null;
  created_at: string;
  last_error: string | null;
  /** ⭐ 2026-12-27：這則是某則主貼的自回覆（reply_to_job_id = 主貼 id） */
  reply_to_job_id: number | null;
  /** ⭐ 2026-12-27：回覆延遲秒數（0 = 立刻、900 = 15 分鐘） */
  reply_after_seconds: number | null;
  /** ⭐ 2026-12-27：回覆角色（supplement / reflect） */
  reply_style: string | null;
  /**
   * ⭐ 2026-12-27：內容群組 id。
   *
   * 同一則內容發三平台 → 三筆 job 共用同一個 group id
   * → 審核台合成**一張卡片**，平台用勾選框選擇，一次核准。
   */
  content_group_id: string | null;
  /**
   * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
   *
   * 分類標籤（tag）→ 審核台的分類依據，可依 tag 篩選。
   * ⚠️ 後端回傳的欄位（TEXT[]）→ 一律是字串陣列（沒有就是空陣列）。
   */
  tags: string[];
}

/** 每張草稿的編輯狀態（未儲存）。 */
interface EditState {
  caption: string;
  /** 輪播圖（不含 QR） */
  images: string[];
  qr: string | null;
  /**
   * ⭐ 2026-12-26：影片（獨立於配圖）。
   *
   *   影片**不進配圖**（Threads 輪播只吃圖片）→ 不在 images 裡。
   *   但 Isaac 要求能「替換 / 刪除影片」→ 需要獨立欄位。
   *   null = 這則草稿沒有影片。
   */
  video: string | null;
}

const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  threads: 'Threads',
};

const CONTENT_LABEL: Record<string, string> = {
  culture: '文化篇',
  product: '產品篇',
};

/**
 * ⭐ 2026-12-27：各平台限制（前端用；後端有同一份 platform-constraints.ts）。
 *
 * ⚠️ 兩邊要一致 —— 後端是權威，前端這份只用於**預先顯示**限制與擋下明顯違規。
 *    Threads 的 500 是實測值（code points），不是官方文件的 bytes。
 */
const PLATFORM_LIMIT: Record<
  'threads' | 'facebook' | 'instagram',
  { maxChars: number; maxImages: number; requiresMedia: boolean }
> = {
  threads: { maxChars: 500, maxImages: 20, requiresMedia: false },
  facebook: { maxChars: 2200, maxImages: 10, requiresMedia: false },
  instagram: { maxChars: 2200, maxImages: 20, requiresMedia: true },
};

/**
 * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
 *
 * 常用分類標籤（快速按鈕）—— 點一下即切換（有→移除、沒有→加上）。
 *
 * 為什麼要「常用 tag」
 * ------------------
 * 分類是為了讓 Isaac 在審核台快速分流（暗語 / 產品 / 新品 / 待改文案…）
 * → 大部分情況就是這幾類 → 一鍵點比打字快。
 * → 但不是限制：文字輸入框可以輸入任意 tag。
 */
const COMMON_TAGS: string[] = [
  '港式暗語',
  '產品',
  '新品',
  '過年',
  '文案待修',
];

/** 每個 tag 的長度上限（與後端單篇 tags API 一致 → 前端也要擋）。 */
const TAG_MAX_LENGTH = 30;
/** 每則貼文的 tag 數量上限（與後端單篇 tags API 一致 → 前端也要擋）。 */
const TAG_MAX_COUNT = 20;

/**
 * 整理 tag 陣列：trim → 去掉空字串 → 去重。
 *
 * ⚠️ 與後端 `updateJobTags()` 的規則一致（前端先擋一次，不要送出髒資料）。
 */
function normalizeTags(tags: string[]): string[] {
  return Array.from(
    new Set(tags.map((t) => t.trim()).filter((t) => t !== ''))
  );
}

type Filter =
  | 'all'
  | 'culture'
  | 'product'
  | 'over_limit'
  // ⭐ 2026-12-26：加平台篩選
  //    Isaac：「不是只貼 threads？為什麼現有的貼文都是貼 FB 的？」
  //    → 原因：審核台只顯示 draft，而 Threads 的貼文多已核准 → 只剩 FB 的草稿。
  //    → 明確的平台篩選讓兩邊都看得到。
  | 'platform_threads'
  | 'platform_facebook'
  | 'platform_instagram';

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 把 ISO 字串轉成 datetime-local 輸入框要的值（本地時區） */
function toLocalInput(iso: string | null): string {
  const base = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(base.getTime()) ? new Date() : base;
  const offset = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 16);
}

/**
 * 字元數（code points）。
 *
 * ⭐ 2026-12-26：原本用 Buffer.byteLength() → 中文 500 字算成 1500，
 *    遠超 500 上限 → 所有草稿都被標成「超標」且核准被擋。
 *    實測（scripts/probe-threads-text-limit.ts）：Threads 接受中文 500 字
 *    （1500 bytes）→ 上限是 500 個字元。
 *
 * ⭐ 2026-12-28 修正：原本寫成 `new TextEncoder().encode(s).length`
 *    → **那還是 bytes！**（TextEncoder 產出 UTF-8 位元組）
 *    → 中文貼文顯示「455 / 500 字元」，實際只有 179 字
 *    → 差 2.5 倍，會誤判超標、把能發的貼文擋掉。
 *    → 正確做法：`Array.from(s).length`（code points）
 *      —— 與後端 `src/lib/social/text-length.ts` 的 charLength() 一致。
 */
function charLen(s: string): number {
  return Array.from(s).length;
}

/**
 * 取這筆草稿實際會發的圖片清單。
 *
 * ⚠️ 規則必須與後端 queue.ts 的 buildMediaUrls() 一致：
 *    media_urls 照順序 → 再 append qr_code_url → 去重。
 *
 * ⭐ 2026-12-28：直接用後端算好的 `effective_images`
 *    → 顯示跟實際發布**一定一致**（不會各算各的漂移）。
 */
function effectiveImages(job: DraftJob): string[] {
  // 後端已經算好（含 QR、去重、影片排除）→ 直接用
  if (Array.isArray(job.effective_images)) return job.effective_images;

  // 相容舊資料（沒有 effective_images 欄位時的 fallback）
  const list: string[] = [];
  const push = (u: string | null | undefined) => {
    if (u && u.trim() && !list.includes(u.trim())) list.push(u.trim());
  };
  for (const u of job.media_urls ?? []) push(u);
  // ⚠️ media_url 可能是**影片**（Facebook 短影音）。
  //    影片不當配圖 → 不能混進配圖清單，
  //    否則儲存時會把影片網址送進 media_urls → 後端拒絕（400）。
  if (list.length === 0 && job.media_url && !isVideoUrl(job.media_url)) {
    push(job.media_url);
  }
  push(job.qr_code_url);
  return list;
}

/**
 * 排程冪等 marker（內部標記）。
 *
 * ⚠️ 這是 scripts/threads-daily-schedule.ts 用的冪等依據，
 *    不是貼文內容 → **不顯示給 Isaac 看**（顯示會誤以為要發出去）。
 *    後端會自動保留 / 剝除它。
 */
const DRAFT_MARKER = '[TH]';

/** 顯示用：剝掉內部 marker，只留真正的貼文文字。 */
function displayCaption(caption: string): string {
  if (caption.startsWith(DRAFT_MARKER)) {
    return caption.slice(DRAFT_MARKER.length).replace(/^\s+/, '');
  }
  return caption;
}

/**
 * 這個媒體是不是影片（不是圖片）。
 *
 * ⚠️ 為什麼需要：Facebook 的短影音草稿配圖是 .mp4，
 *    `<img src="....mp4">` 永遠不會成功 → onError 會把圖藏掉，
 *    留下一個空白方塊（看起來像「圖不見了」）。
 *
 *    影片**不進配圖編輯**：Isaac 的要求是「如果是影片就不要用」→
 *    影片草稿在審核台不提供換圖／排序（Threads 輪播也只吃圖片）。
 *
 * ⭐ 2026-12-28：這是「只看副檔名」的快速判斷。
 *    素材走 `/api/social/media/<id>`（**沒有副檔名**）→ 會誤判成圖片。
 *    → 真正的影片判定請用後端給的 `job.effective_video`。
 */
function isVideoUrl(url: string): boolean {
  return /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url);
}

/**
 * ⭐ 2026-12-28：這筆草稿的影片網址（後端查 DB 判定，可靠）。
 *
 * 優先用後端的 `effective_video`（它查了 `social_media_assets.mime_type`）
 * → 沒有才退回副檔名判斷（相容舊資料）。
 */
function jobVideo(job: DraftJob): string | null {
  if (job.effective_video) return job.effective_video;
  if (job.media_url && isVideoUrl(job.media_url)) return job.media_url;
  return null;
}

/** 從實際圖片清單拆出「輪播圖」與「QR」（QR 永遠是最後一張）。 */
function splitImages(job: DraftJob): { images: string[]; qr: string | null } {
  const all = effectiveImages(job);
  if (job.qr_code_url && all[all.length - 1] === job.qr_code_url) {
    return { images: all.slice(0, -1), qr: job.qr_code_url };
  }
  return { images: all, qr: job.qr_code_url };
}

/**
 * ⭐ 2026-12-28：素材庫裡的素材是不是**影片**。
 *
 * ⚠️ 素材庫（`social_media_assets`）圖片與影片**混在同一張表**
 *    → 用 `<img src="....mp4">` 會是空白方塊
 *    → 而且影片不能被選來當配圖（Threads 輪播只吃圖片）。
 *
 * 判定順序：mime_type → 副檔名（相容沒有 mime_type 的舊資料）。
 */
function isVideoAsset(a: {
  mime_type?: string;
  filename?: string;
  url?: string;
}): boolean {
  const mime = (a.mime_type ?? '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  if (mime.startsWith('image/')) return false;
  const name = a.filename ?? a.url ?? '';
  return /\.(mp4|mov|m4v|webm)(\?|$)/i.test(name);
}

/**
 * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
 *
 * 分類標籤（tag）編輯器 —— 單篇卡片與群組卡片共用。
 *
 * 為什麼做成獨立元件
 * ------------------
 * - tag 編輯有「自訂輸入框」的狀態（輸入到一半的字、輸入框開著沒有）
 *   → 放在卡片裡會讓兩種卡片各寫一份 → 容易改到其中一邊。
 * - 單篇與群組的差別只有「外觀/文案/儲存目標」，互動邏輯完全一樣
 *   → 抽成元件後只差一個 callback。
 *
 * 互動
 * ----
 * - 常用 tag 快速按鈕：點一下即切換（有 → 移除、沒有 → 加上）
 * - 文字輸入框：輸入任意 tag，按 Enter 新增
 * - 「儲存」按鈕：把目前的 tag 送到後端
 *
 * ⚠️ 已核准（approved）的貼文只能**唯讀顯示**（不能改）
 *    → 否則「實際發出去的」會與「核准時看到的」不一致。
 */
function TagEditor({
  tags,
  readOnly,
  saving,
  savingLabel,
  dirty,
  onToggle,
  onAddCustom,
  onSave,
  title,
}: {
  /** 目前顯示的 tag */
  tags: string[];
  /** 唯讀（已核准的貼文不能改） */
  readOnly: boolean;
  /** 儲存中 */
  saving: boolean;
  /** 儲存按鈕的文字 */
  savingLabel: string;
  /** 有未儲存的修改 */
  dirty: boolean;
  /** 切換一個 tag */
  onToggle: (tag: string) => void;
  /** 新增一個自訂 tag */
  onAddCustom: (raw: string) => void;
  /** 儲存 */
  onSave: () => void;
  /** 區塊標題 */
  title: string;
}) {
  const [inputOpen, setInputOpen] = useState(false);
  const [text, setText] = useState('');

  // ⚠️ 輸入框開著時才顯示；關掉要把輸入的字清掉（避免下次開殘留舊字）
  const closeInput = () => {
    setInputOpen(false);
    setText('');
  };

  const submit = () => {
    const clean = text.trim();
    if (!clean) {
      closeInput();
      return;
    }
    onAddCustom(clean);
    setText('');
  };

  return (
    <div className="rounded border border-gray-200 bg-gray-50/60 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-gray-700">
          {title}
          {tags.length > 0 && (
            <span className="ml-1 text-gray-500">（{tags.length} 個）</span>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <button
              onClick={() => (inputOpen ? closeInput() : setInputOpen(true))}
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
              title="自己打一個分類"
            >
              {inputOpen ? '取消' : '＋ 自訂 tag'}
            </button>
          )}
          {!readOnly && (
            <button
              onClick={onSave}
              disabled={!dirty || saving}
              className={
                dirty
                  ? 'rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300'
                  : 'rounded bg-gray-300 px-3 py-1 text-xs font-medium text-white disabled:cursor-not-allowed'
              }
            >
              {saving ? '儲存中…' : savingLabel}
            </button>
          )}
        </div>
      </div>

      {/* ── 目前有的 tag（徽章；唯讀時不可點） ── */}
      <div className="mb-2 flex flex-wrap gap-1.5">
        {tags.length === 0 ? (
          <span className="text-xs text-gray-500">（還沒有分類）</span>
        ) : (
          tags.map((t) => (
            <button
              key={t}
              onClick={() => !readOnly && onToggle(t)}
              disabled={readOnly}
              className={
                readOnly
                  ? 'rounded bg-gray-200 px-2 py-0.5 text-[11px] font-medium text-gray-700'
                  : 'rounded bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-800 hover:bg-indigo-200'
              }
              title={readOnly ? '已核准的貼文不可改分類' : '點一下移除這個分類'}
            >
              #{t}
            </button>
          ))
        )}
      </div>

      {/* ── 常用 tag 快速按鈕 ── */}
      {!readOnly && (
        <div className="flex flex-wrap gap-1.5">
          {COMMON_TAGS.map((t) => {
            const on = tags.includes(t);
            return (
              <button
                key={t}
                onClick={() => onToggle(t)}
                className={
                  on
                    ? 'rounded border border-indigo-500 bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white'
                    : 'rounded border border-gray-300 bg-white px-2 py-0.5 text-[11px] text-gray-600 hover:bg-gray-50'
                }
                title={on ? '點一下移除' : '點一下加上這個分類'}
              >
                {on ? '✓ ' : ''}
                {t}
              </button>
            );
          })}
        </div>
      )}

      {/* ── 自訂 tag 輸入框（按 Enter 新增） ── */}
      {inputOpen && !readOnly && (
        <div className="mt-2 flex items-center gap-2">
          <input
            autoFocus
            value={text}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                submit();
              }
            }}
            placeholder="輸入分類後按 Enter…"
            className="flex-1 rounded border border-gray-300 px-2 py-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-300"
          />
          <button
            onClick={submit}
            className="rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-700"
          >
            新增
          </button>
        </div>
      )}

      {dirty && !readOnly && (
        <span className="mt-2 inline-block rounded bg-orange-100 px-2 py-1 text-[10px] font-medium text-orange-800">
          有未儲存的分類修改
        </span>
      )}
    </div>
  );
}

export default function SocialDraftsPage() {
  const [jobs, setJobs] = useState<DraftJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [schedules, setSchedules] = useState<Record<number, string>>({});
  const [filter, setFilter] = useState<Filter>('all');
  /** 每張草稿的編輯狀態 */
  const [edits, setEdits] = useState<Record<number, EditState>>({});
  /** 正在上傳的草稿 id */
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const fileInputs = useRef<Record<number, HTMLInputElement | null>>({});

  /**
   * ⭐ 2026-12-27：群組的平台勾選狀態。
   *
   * key = content_group_id，value = 勾選的平台集合
   * → 同一則內容的三平台，勾哪些就發哪些 → 一次核准。
   */
  const [groupSelection, setGroupSelection] = useState<
    Record<string, string[]>
  >({});
  /** 正在群組核准的群組 id */
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  /** 素材庫（已上傳的圖片） */
  const [assets, setAssets] = useState<
    Array<{
      id: number;
      filename: string;
      url: string;
      size_bytes: number;
      /** 'library' = 素材庫（DB，runtime 可寫）/ 'static' = 靜態素材（public/threads/） */
      source?: string;
      /**
       * ⭐ 2026-12-28：素材的 MIME type。
       *
       * ⚠️ 素材庫裡**可能混有影片**（`social_media_assets` 存 image 與 video 兩種）
       *    → 影片要用 `<video>` 顯示，不能用 `<img>`（會是空白方塊）
       *    → 而且影片**不能被選來當配圖**（輪播只吃圖片）。
       */
      mime_type?: string;
    }>
  >([]);
  /** 正在挑素材的草稿 id */
  const [pickingAssetFor, setPickingAssetFor] = useState<number | null>(null);
  /**
   * ⭐ 2026-12-27：正在挑素材的**群組** id。
   *
   * 群組模式下，選一張圖要同時套用到群組內所有平台的主貼
   * （三平台本來就是同一則內容 → 配圖應該一致）。
   *
   * ⚠️ 2026-12-28：這個 state 之前**宣告了但從沒被用到**
   *    → 群組卡片沒有任何媒體編輯 UI → Isaac 沒辦法在群組模式下加圖。
   *    → 現在真的接上（見下方 applyAssetToGroup / 群組卡片的媒體區塊）。
   */
  const [pickingAssetForGroup, setPickingAssetForGroup] = useState<
    string | null
  >(null);

  /**
   * ⭐ 2026-12-28：群組的媒體編輯狀態（未儲存）。
   *
   * 為什麼要獨立一份（不直接用 edits[job.id]）：
   *   群組是一次改三個平台 → 一份狀態、一次儲存（呼叫群組媒體 API）
   *   → 不會三個平台的配圖各自漂移。
   */
  const [groupEdits, setGroupEdits] = useState<
    Record<string, { images: string[]; qr: string | null; video: string | null }>
  >({});
  /**
   * ⭐ 2026-12-29：群組的**文字**編輯狀態（未儲存）。
   *
   * 為什麼要獨立一份（不混進 `groupEdits`）：
   *   `groupEdits` 是**媒體**用的（images / qr / video），型別完全不同
   *   → 混在一起會分不清「有未儲存的媒體修改」跟「有未儲存的文字修改」
   *   → 群組的核准按鈕要在**任一邊**有未儲存修改時停用。
   *
   * 結構：groupId → platform → 文字
   * ⚠️ 只存「**未儲存**的修改」→ 沒改過的平台要從伺服器版本推導
   *    （見 groupCaptionValue()）。
   */
  const [groupCaptionEdits, setGroupCaptionEdits] = useState<
    Record<string, Record<string, string>>
  >({});
  /** 正在儲存群組文字的群組 id */
  const [savingGroupCaptionId, setSavingGroupCaptionId] = useState<
    string | null
  >(null);
  /**
   * ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
   *
   * **單篇**的 tag 編輯狀態（未儲存）。
   * 結構：job id → tag 陣列
   *
   * ⚠️ 只存「**未儲存**的修改」→ 沒改過的要退回伺服器版本（見 jobTagsValue()）。
   */
  const [tagEdits, setTagEdits] = useState<Record<number, string[]>>({});
  /**
   * ⭐ 2026-12-29：群組的 tag 編輯狀態（未儲存）。
   *
   * 為什麼要獨立一份：
   *   - 群組是一次套用到三個平台 → 一份狀態、一次儲存（呼叫群組 tag API）
   *   - key = 群組 id（不是 job id）→ 跟群組的媒體／文字編輯一致
   */
  const [groupTagEdits, setGroupTagEdits] = useState<
    Record<string, string[]>
  >({});
  /** 正在儲存 tag 的單篇 job id */
  const [savingTagJobId, setSavingTagJobId] = useState<number | null>(null);
  /** 正在儲存 tag 的群組 id */
  const [savingGroupTagId, setSavingGroupTagId] = useState<string | null>(null);
  /** tag 篩選（單選；再點一次同一個 tag → 取消篩選） */
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  /** 正在上傳的群組 id */
  const [uploadingGroupId, setUploadingGroupId] = useState<string | null>(null);
  /** 正在儲存群組媒體的群組 id */
  const [savingGroupId, setSavingGroupId] = useState<string | null>(null);
  /** 群組的檔案選擇框 */
  const groupFileInputs = useRef<
    Record<string, HTMLInputElement | null>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch('/admin/api/social/drafts');
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '載入失敗');
      const list: DraftJob[] = data.jobs || [];
      setJobs(list);
      // 預設排定時間 = 現在 + 10 分鐘（留一點反應時間，也一定不會早於當下）
      const now = new Date(Date.now() + 10 * 60_000);
      const def = toLocalInput(now.toISOString());
      const next: Record<number, string> = {};
      for (const j of list) {
        next[j.id] = j.scheduled_for ? toLocalInput(j.scheduled_for) : def;
      }
      setSchedules(next);
      // 重置編輯狀態（以伺服器版本為準）
      const nextEdits: Record<number, EditState> = {};
      for (const j of list) {
        const { images, qr } = splitImages(j);
        // ⚠️ 顯示時剝掉內部 marker（那是排程用的，不是貼文內容）
        nextEdits[j.id] = {
          caption: displayCaption(j.caption),
          images,
          qr,
          // ⭐ 2026-12-26：影片獨立於配圖（影片不當配圖，但可替換／刪除）
          // ⭐ 2026-12-28：用後端查 DB 的判定（素材網址沒有副檔名）
          video: jobVideo(j),
        };
      }
      setEdits(nextEdits);

      // ⭐ 2026-12-27：初始化群組的平台勾選（預設全選該群組有的平台）
      const sel: Record<string, string[]> = {};
      for (const j of list) {
        if (!j.content_group_id) continue;
        if (!sel[j.content_group_id]) sel[j.content_group_id] = [];
        if (!sel[j.content_group_id].includes(j.platform)) {
          sel[j.content_group_id].push(j.platform);
        }
      }
      setGroupSelection(sel);

      // ⚠️ ⭐ 2026-12-29：群組的**文字**編輯狀態也要重置
      //    （伺服器版本才是權威 → 未儲存的修改不能留在畫面上）
      //    與既有的 setEdits(nextEdits) 同一個時機。
      setGroupCaptionEdits({});

      // ⭐ 2026-12-29：tag 的編輯狀態也要重置（伺服器版本才是權威）
      setTagEdits({});
      setGroupTagEdits({});
    } catch (e: any) {
      setError(e.message || '載入失敗');
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * ⭐ 2026-12-27：載入素材庫（已上傳的圖片）。
   *
   * Isaac：「上傳過的圖片可以對應就拿出來用」
   * → 審核台可直接從素材庫挑圖當配圖，不用重新上傳。
   */
  const loadAssets = useCallback(async () => {
    try {
      const r = await fetch('/api/social/media/assets');
      const data = await r.json();
      if (r.ok && Array.isArray(data.assets)) setAssets(data.assets);
    } catch {
      // 素材庫載入失敗不影響主要流程
    }
  }, []);
  const filtered = useMemo(() => {
    // ⭐ 2026-12-29：tag 篩選（tag 當作分類依據）
    //    → 先做完一般篩選，再只留下「有這個 tag」的貼文。
    //    ⚠️ 群組卡片的主貼與自回覆：只要**群組內任一則**有這個 tag 就整組顯示
    //       （tag 是跟著內容走的 → 篩選要把整組一起撈出來，不然會看到半張卡片）。
    const base = (() => {
      switch (filter) {
        case 'culture':
          return jobs.filter((j) => j.content_type === 'culture');
        case 'product':
          return jobs.filter((j) => j.content_type === 'product');
        case 'over_limit':
          return jobs.filter(
            (j) => j.text_limit > 0 && j.caption_chars > j.text_limit
          );
        case 'platform_threads':
          return jobs.filter((j) => j.platform === 'threads');
        case 'platform_facebook':
          return jobs.filter((j) => j.platform === 'facebook');
        case 'platform_instagram':
          return jobs.filter((j) => j.platform === 'instagram');
        default:
          return jobs;
      }
    })();

    if (!tagFilter) return base;

    const hasTag = (j: DraftJob) =>
      Array.isArray(j.tags) && j.tags.includes(tagFilter);

    // 群組：整組一起撈（主貼或自回覆有 tag → 整組顯示）
    const groupIdsWithTag = new Set<string>();
    for (const j of jobs) {
      if (!hasTag(j)) continue;
      if (j.content_group_id) groupIdsWithTag.add(j.content_group_id);
    }

    return base.filter(
      (j) =>
        hasTag(j) ||
        (!!j.content_group_id && groupIdsWithTag.has(j.content_group_id))
    );
  }, [jobs, filter, tagFilter]);

  /**
   * ⭐ 2026-12-27：把草稿分成「群組」與「單篇」。
   *
   * Isaac：「同一個內容不要出現兩次」
   *   「能不能則貼文用在三個平台，如果可以請把三個平台做成勾選來選擇就好了，
   *     不用同一個內容被核准三次」
   *
   * → 同一 content_group_id 的多筆 → 合成**一張卡片**（群組卡片）
   * → 單筆（沒有群組 id 或只有一個平台）→ 一般卡片
   *
   * 回覆鏈（reply_to_job_id）→ 不併入群組卡片（它們是主貼的延伸）
   */
  const groups = useMemo(() => {
    const byGroup = new Map<string, DraftJob[]>();
    const singles: DraftJob[] = [];

    for (const j of filtered) {
      if (j.reply_to_job_id) {
        // 回覆：歸到它的主貼群組（若主貼有群組）或當單篇
        const parent = filtered.find((x) => x.id === j.reply_to_job_id);
        const gid = parent?.content_group_id;
        if (gid) {
          const list = byGroup.get(gid) ?? [];
          list.push(j);
          byGroup.set(gid, list);
        } else {
          singles.push(j);
        }
        continue;
      }
      if (j.content_group_id) {
        const list = byGroup.get(j.content_group_id) ?? [];
        list.push(j);
        byGroup.set(j.content_group_id, list);
      } else {
        singles.push(j);
      }
    }

    // 群組內：主貼在前、回覆在後；平台順序 threads → facebook → instagram
    const PLATFORM_ORDER = ['threads', 'facebook', 'instagram'];
    const groupList = Array.from(byGroup.entries()).map(([gid, list]) => {
      const sorted = [...list].sort((a, b) => {
        const aReply = a.reply_to_job_id ? 1 : 0;
        const bReply = b.reply_to_job_id ? 1 : 0;
        if (aReply !== bReply) return aReply - bReply;
        return (
          PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform) ||
          a.id - b.id
        );
      });
      return {
        groupId: gid,
        jobs: sorted,
        platforms: sorted.filter((j) => !j.reply_to_job_id).map((j) => j.platform),
      };
    });

    return { groupList, singles };
  }, [filtered]);

  /**
   * ⭐ 2026-12-27：群組的「最大公因數」限制檢查（前端預先檢查）。
   *
   * Isaac：「要注意不同平台的限制，比如字數，媒體等等的」
   *   「以最大公因數來建立」
   *
   * → 勾選的平台交集：字數取最小、圖片上限取最小、勾 IG 就需要媒體。
   */


  const groupConstraint = useMemo(() => {
    const out: Record<
      string,
      {
        maxChars: number;
        chars: number;
        maxImages: number;
        images: number;
        needsMedia: boolean;
        ok: boolean;
        reason: string | null;
      }
    > = {};

    for (const g of groups.groupList) {
      const selected = groupSelection[g.groupId] ?? [];
      const members = g.jobs.filter(
        (j) => !j.reply_to_job_id && selected.includes(j.platform)
      );
      if (members.length === 0) continue;

      const limits = members.map((j) => PLATFORM_LIMIT[j.platform]);
      const maxChars = Math.min(...limits.map((l) => l.maxChars));
      const maxImages = Math.min(...limits.map((l) => l.maxImages));
      const needsMedia = limits.some((l) => l.requiresMedia);

      // 用群組內最長的文案、最多的媒體來檢查（三平台文案可能不同）
      // ⚠️ ⭐ 2026-12-29：優先用群組的**文字**編輯狀態（未儲存時也要即時顯示）
      //    （⚠️ 不能呼叫 groupCaptionValue() → 那個 const 宣告在後面，會 TDZ）
      const gCe = groupCaptionEdits[g.groupId];
      const chars = Math.max(
        ...members.map((j) => {
          const dirty = gCe?.[j.platform];
          const text =
            typeof dirty === 'string' ? dirty : displayCaption(j.caption);
          return charLen(text);
        })
      );
      // ⭐ 2026-12-28：媒體張數要含 QR（QR 是最後一張圖，真的會發出去）
      //    且優先用群組的編輯狀態（未儲存時也要即時顯示）
      const gGe = groupEdits[g.groupId];
      const images = Math.max(
        ...members.map((j) =>
          gGe
            ? gGe.images.length + (gGe.qr ? 1 : 0)
            : effectiveImages(j).length
        )
      );

      let reason: string | null = null;
      if (chars > maxChars) {
        reason = `文字 ${chars} 字，超過共同上限 ${maxChars} 字`;
      } else if (images > maxImages) {
        reason = `媒體 ${images} 個，超過共同上限 ${maxImages} 個`;
      } else if (needsMedia && images === 0) {
        reason = '勾選的平台需要媒體，但目前沒有配圖';
      }

      out[g.groupId] = {
        maxChars,
        chars,
        maxImages,
        images,
        needsMedia,
        ok: reason === null,
        reason,
      };
    }

    return out;
  }, [groups.groupList, groupSelection, edits, groupEdits, groupCaptionEdits]);

  /** ⭐ 2026-12-27：切換群組裡某個平台的勾選 */
  const toggleGroupPlatform = (groupId: string, platform: string) => {
    setGroupSelection((prev) => {
      const cur = prev[groupId] ?? [];
      const next = cur.includes(platform)
        ? cur.filter((p) => p !== platform)
        : [...cur, platform];
      return { ...prev, [groupId]: next };
    });
  };

  /**
   * ⭐ 2026-12-27：一次核准整個群組（勾選的平台）。
   *
   * → 走 /api/social/publish/group/<id>/approve
   * → 後端會套用「最大公因數」限制檢查 + 每個 job 的 validateForApproval
   */
  const approveGroup = async (
    groupId: string,
    platforms: string[],
    scheduledForIso: string
  ) => {
    setBusyGroup(groupId);
    setError(null);
    try {
      const r = await fetch(
        `/api/social/publish/group/${encodeURIComponent(groupId)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            platforms,
            scheduled_for: scheduledForIso,
          }),
        }
      );
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '群組核准失敗');
      const failed = (data.results || []).filter((x: any) => !x.ok);
      // ⭐ 2026-12-29：回報要說清楚「這次到底發生什麼事」
      //   實測事故：畫面只顯示「已核准 0 則」→ Isaac 以為失敗了
      //   但 DB 裡三筆其實都是 approved（他上一輪就核准過）
      //   → 現在分成三段：本次核准 / 早就核准 / 真的被擋
      const approvedNow = data.approved || 0;
      const alreadyApproved = data.alreadyApproved ?? 0; // 數量
      // ⚠️ 「早就核准」不在 results 裡（維持 results 的契約）
      //   → results 裡的 !ok 全都是「真的被擋」
      const blocked = failed;
      const lines: string[] = [];
      if (approvedNow > 0) {
        lines.push(
          `✓ 已核准 ${approvedNow} 則（${platforms
            .map((p) => PLATFORM_LABEL[p])
            .join(' / ')}）`
        );
        if (data.approvedReplies > 0) {
          lines.push(`，含 ${data.approvedReplies} 則自回覆`);
        }
      }
      if (alreadyApproved > 0) {
        lines.push(
          `ℹ️ 另有 ${alreadyApproved} 則先前就已核准（排定時間未被更動）`
        );
      }
      if (approvedNow === 0 && alreadyApproved === 0 && blocked.length === 0) {
        lines.push('✓ 沒有需要核准的貼文');
      }
      if (blocked.length > 0) {
        lines.push(
          `⚠️ 有 ${blocked.length} 則被擋：\n` +
            blocked
              .map((f: any) => `#${f.id} ${f.platform}: ${f.reason}`)
              .join('\n')
        );
      }
      alert(lines.join('\n'));
      await load();
    } catch (e: any) {
      setError(e.message || '群組核准失敗');
    } finally {
      setBusyGroup(null);
    }
  };

  /**
   * ⭐ 2026-12-27：從素材庫挑一張圖當配圖。
   *
   * Isaac：「上傳過的圖片可以對應就拿出來用」
   * → 套用到該草稿的配圖清單（取代或加入），然後按「儲存修改」寫進 DB。
   */
  const applyAsset = (jobId: number, url: string, mode: 'replace' | 'append') => {
    setEdits((prev) => {
      const cur = prev[jobId];
      if (!cur) return prev;
      const images = mode === 'replace' ? [url] : [...cur.images, url];
      return { ...prev, [jobId]: { ...cur, images } };
    });
    setPickingAssetFor(null);
  };

  /**
   * ⭐ 2026-12-28：群組**伺服器版本**的媒體（沒未儲存修改時的現況）。
   */
  const groupServerMedia = (
    groupId: string
  ): { images: string[]; qr: string | null; video: string | null } | null => {
    const g = groups.groupList.find((x) => x.groupId === groupId);
    const baseJob = g?.jobs.find((j) => !j.reply_to_job_id);
    if (!baseJob) return null;
    const { images, qr } = splitImages(baseJob);
    return { images, qr, video: jobVideo(baseJob) };
  };

  /**
   * ⭐ 2026-12-28：群組目前的媒體狀態。
   *
   * `groupEdits` 只存「**未儲存**的修改」→ 沒有修改時要從伺服器版本推導。
   *
   * ⚠️ 這個 helper 是必要的：
   *    「從素材庫選」／「+ 新增配圖」是群組**第一次**動媒體的入口
   *    → 那時候 groupEdits 還是空的 → 直接改 prev[groupId] 會變成 no-op
   *    → 按了沒反應（這就是 Isaac 說的「貼文沒法加圖片/影片」）。
   *
   * @param dirtyState 呼叫端正在更新的那份未儲存狀態（避免用到過期的 closure）
   */
  const groupMediaState = (
    groupId: string,
    dirtyState?: { images: string[]; qr: string | null; video: string | null }
  ): { images: string[]; qr: string | null; video: string | null } | null => {
    const dirty = dirtyState ?? groupEdits[groupId];
    if (dirty) return dirty;
    return groupServerMedia(groupId);
  };

  /**
   * ⭐ 2026-12-28：從素材庫挑一張圖，套用到**整個群組**。
   *
   * 群組模式下，選一張圖要同時套用到群組內所有平台的主貼
   * （三平台本來就是同一則內容 → 配圖應該一致）。
   */
  const applyAssetToGroup = (
    groupId: string,
    url: string,
    mode: 'replace' | 'append'
  ) => {
    // ⚠️ 用 groupMediaState() 取現況（含伺服器版本），不能只讀 groupEdits
    const cur = groupMediaState(groupId);
    if (!cur) return;
    const images = mode === 'replace' ? [url] : [...cur.images, url];
    setGroupEdits((prev) => ({ ...prev, [groupId]: { ...cur, images } }));
    setPickingAssetForGroup(null);
  };

  /**
   * ⭐ 2026-12-28：儲存群組的媒體（配圖 / QR / 影片）。
   *
   * 呼叫 `PATCH /api/social/publish/group/<groupId>/media`
   * → 後端一次套用到群組內所有 draft 的主貼（回覆鏈不參與）。
   */
  const saveGroupMedia = async (groupId: string) => {
    const e = groupEdits[groupId];
    if (!e) return;
    setSavingGroupId(groupId);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/group/${groupId}/media`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          media_urls: e.images,
          qr_code_url: e.qr,
          ...(e.video
            ? { media_url: e.video }
            : { remove_media_url: true }),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '儲存群組媒體失敗');

      setGroupEdits((prev) => {
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
      await load();
      alert(`✓ 已更新群組 ${groupId} 的媒體（${data.updated} 個平台）`);
    } catch (err: any) {
      setError(err.message || '儲存群組媒體失敗');
    } finally {
      setSavingGroupId(null);
    }
  };

  /**
   * ⭐ 2026-12-29：群組某個平台**目前顯示**的文字。
   *
   * `groupCaptionEdits` 只存「**未儲存**的修改」
   * → 沒改過的平台要退回伺服器版本（displayCaption 剝掉 [TH] marker）。
   */
  const groupCaptionValue = (
    groupId: string,
    platform: string,
    serverCaption: string
  ): string => {
    const dirty = groupCaptionEdits[groupId]?.[platform];
    if (typeof dirty === 'string') return dirty;
    return displayCaption(serverCaption);
  };

  /**
   * ⭐ 2026-12-29：群組的**文字**有沒有未儲存修改。
   *
   * → 群組的核准按鈕要在有未儲存修改時停用
   *   （避免「核准的內容」跟「實際發出去的內容」不一致）。
   */
  const isGroupCaptionDirty = useCallback(
    (groupId: string): boolean => {
      const editsForGroup = groupCaptionEdits[groupId];
      if (!editsForGroup) return false;
      const g = groups.groupList.find((x) => x.groupId === groupId);
      if (!g) return false;
      for (const j of g.jobs) {
        if (j.reply_to_job_id) continue;
        const dirty = editsForGroup[j.platform];
        if (typeof dirty !== 'string') continue;
        if (dirty !== displayCaption(j.caption)) return true;
      }
      return false;
    },
    [groupCaptionEdits, groups.groupList]
  );

  /**
   * ⭐ 2026-12-29：單篇的 tag 有沒有未儲存修改。
   */
  const isTagDirty = useCallback(
    (job: DraftJob): boolean => {
      const dirty = tagEdits[job.id];
      if (!Array.isArray(dirty)) return false;
      const server = Array.isArray(job.tags) ? job.tags : [];
      if (dirty.length !== server.length) return true;
      return dirty.some((t, i) => t !== server[i]);
    },
    [tagEdits]
  );

  /**
   * ⭐ 2026-12-29：群組的 tag 有沒有未儲存修改。
   */
  const isGroupTagDirty = useCallback(
    (groupId: string, mainJobs: DraftJob[]): boolean => {
      const dirty = groupTagEdits[groupId];
      if (!Array.isArray(dirty)) return false;
      const base = mainJobs[0];
      const server = base && Array.isArray(base.tags) ? base.tags : [];
      if (dirty.length !== server.length) return true;
      return dirty.some((t, i) => t !== server[i]);
    },
    [groupTagEdits]
  );

  /**
   * ⭐ 2026-12-29：全部可用的 tag（從所有草稿收集）+ 各自的數量。
   *
   * 收集來源：**所有**草稿（不是只有篩選後的）→ 否則篩選一次就看不到其他 tag。
   */
  const tagStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const j of jobs) {
      for (const t of Array.isArray(j.tags) ? j.tags : []) {
        if (!t) continue;
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    // 依數量排序（多的在前）；同數量依名稱排 → 畫面順序穩定
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-TW'))
      .map(([tag, count]) => ({ tag, count }));
  }, [jobs]);

  /**
   * ⭐ 2026-12-29：儲存群組的**貼文文字**。
   *
   * 呼叫 `PATCH /api/social/publish/group/<groupId>/caption`
   * → 後端一次套用到群組內所有 draft 的主貼（回覆鏈不參與）。
   *
   * ⚠️ 這支 API **絕對不會發布任何東西** → 改完還是要另外按核准。
   */
  const saveGroupCaption = async (groupId: string) => {
    const editsForGroup = groupCaptionEdits[groupId];
    if (!editsForGroup) return;

    const g = groups.groupList.find((x) => x.groupId === groupId);
    if (!g) return;

    // ── 儲存前先檢查字元上限（用群組內各平台上限的最小值） ──
    //    ⚠️ 這是「最大公因數」：群組一次核准多平台 → 內容必須同時滿足所有平台
    const mainJobs = g.jobs.filter((j) => !j.reply_to_job_id);
    const groupLimit = Math.min(
      ...mainJobs.map((j) => PLATFORM_LIMIT[j.platform]?.maxChars ?? 2200)
    );
    for (const j of mainJobs) {
      const dirty = editsForGroup[j.platform];
      if (typeof dirty !== 'string') continue;
      const chars = charLen(dirty);
      if (chars > groupLimit) {
        setError(
          `群組 ${groupId} 的 ${PLATFORM_LABEL[j.platform] ?? j.platform} 文字是 ` +
            `${chars} 字元，超過群組共同上限 ${groupLimit} 字元 —— 請先縮短再儲存`
        );
        return;
      }
    }

    // ── 決定要用「統一文案」還是「分平台文案」 ──
    //    三平台文案本來就相同（常見情況）→ 送 caption（一次套用）
    //    三平台文案不同 → 送 captions（每個平台各自的字）
    const changedPlatforms = mainJobs.filter((j) => {
      const dirty = editsForGroup[j.platform];
      return (
        typeof dirty === 'string' && dirty !== displayCaption(j.caption)
      );
    });
    if (changedPlatforms.length === 0) return;

    const allSame = changedPlatforms.every(
      (j) =>
        editsForGroup[j.platform] ===
        editsForGroup[changedPlatforms[0].platform]
    );

    setSavingGroupCaptionId(groupId);
    setError(null);
    try {
      const body: Record<string, unknown> = allSame
        ? { caption: editsForGroup[changedPlatforms[0].platform] }
        : {
            captions: changedPlatforms.reduce<Record<string, string>>(
              (acc, j) => {
                acc[j.platform] = editsForGroup[j.platform];
                return acc;
              },
              {}
            ),
          };

      const r = await fetch(
        `/api/social/publish/group/${encodeURIComponent(groupId)}/caption`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '儲存群組文字失敗');

      // 清掉這個群組的文字編輯狀態
      setGroupCaptionEdits((prev) => {
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
      await load();
      alert(`✓ 已更新群組 ${groupId} 的文字（${data.updated} 個平台）`);
    } catch (err: any) {
      setError(err.message || '儲存群組文字失敗');
    } finally {
      setSavingGroupCaptionId(null);
    }
  };

  // ══════════════════════════════════════════════════════════════
  // ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」
  //    → 審核台的 tag 編輯（單篇 + 群組）與 tag 篩選
  // ══════════════════════════════════════════════════════════════

  /**
   * 這則貼文**目前顯示**的 tag。
   *
   * `tagEdits` 只存「**未儲存**的修改」→ 沒改過的要退回伺服器版本。
   */
  const jobTagsValue = (job: DraftJob): string[] => {
    const dirty = tagEdits[job.id];
    if (Array.isArray(dirty)) return dirty;
    return Array.isArray(job.tags) ? job.tags : [];
  };

  /**
   * 群組**目前顯示**的 tag。
   *
   * 群組的 tag = 群組內主貼的 tag（後端一次套用到三個平台 → 他們的 tag 相同）
   * → 取第一個主貼當基準；沒有未儲存修改就用伺服器版本。
   */
  const groupTagsValue = (groupId: string, mainJobs: DraftJob[]): string[] => {
    const dirty = groupTagEdits[groupId];
    if (Array.isArray(dirty)) return dirty;
    const base = mainJobs[0];
    return base && Array.isArray(base.tags) ? base.tags : [];
  };

  /**
   * 切換一個 tag（有 → 移除、沒有 → 加上）。
   *
   * ⚠️ 前端也要擋上限（後端也會擋，但不要送出髒資料浪費一次往返）。
   *
   * @param current 目前顯示的 tag
   * @param tag 要切換的 tag
   * @param apply 套用結果的 callback
   */
  const toggleTag = (
    current: string[],
    tag: string,
    apply: (next: string[]) => void
  ) => {
    const clean = tag.trim();
    if (!clean) return;
    if (clean.length > TAG_MAX_LENGTH) {
      setError(`分類標籤最長 ${TAG_MAX_LENGTH} 個字元：「${clean}」`);
      return;
    }
    const has = current.includes(clean);
    const next = has
      ? current.filter((t) => t !== clean)
      : [...current, clean];
    if (!has && next.length > TAG_MAX_COUNT) {
      setError(`分類標籤最多 ${TAG_MAX_COUNT} 個`);
      return;
    }
    apply(next);
  };

  /** 單篇：切換 tag */
  const toggleJobTag = (job: DraftJob, tag: string) => {
    toggleTag(jobTagsValue(job), tag, (next) =>
      setTagEdits((prev) => ({ ...prev, [job.id]: next }))
    );
  };

  /** 群組：切換 tag（一次套用到三個平台） */
  const toggleGroupTag = (groupId: string, mainJobs: DraftJob[], tag: string) => {
    toggleTag(groupTagsValue(groupId, mainJobs), tag, (next) =>
      setGroupTagEdits((prev) => ({ ...prev, [groupId]: next }))
    );
  };

  /** 單篇：新增一個自訂 tag（文字輸入框按 Enter） */
  const addCustomJobTag = (job: DraftJob, raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (clean.length > TAG_MAX_LENGTH) {
      setError(`分類標籤最長 ${TAG_MAX_LENGTH} 個字元：「${clean}」`);
      return;
    }
    const current = jobTagsValue(job);
    if (current.includes(clean)) return;
    if (current.length + 1 > TAG_MAX_COUNT) {
      setError(`分類標籤最多 ${TAG_MAX_COUNT} 個`);
      return;
    }
    setTagEdits((prev) => ({
      ...prev,
      [job.id]: [...current, clean],
    }));
  };

  /** 群組：新增一個自訂 tag */
  const addCustomGroupTag = (
    groupId: string,
    mainJobs: DraftJob[],
    raw: string
  ) => {
    const clean = raw.trim();
    if (!clean) return;
    if (clean.length > TAG_MAX_LENGTH) {
      setError(`分類標籤最長 ${TAG_MAX_LENGTH} 個字元：「${clean}」`);
      return;
    }
    const current = groupTagsValue(groupId, mainJobs);
    if (current.includes(clean)) return;
    if (current.length + 1 > TAG_MAX_COUNT) {
      setError(`分類標籤最多 ${TAG_MAX_COUNT} 個`);
      return;
    }
    setGroupTagEdits((prev) => ({ ...prev, [groupId]: [...current, clean] }));
  };

  /**
   * ⭐ 2026-12-29：儲存**單篇**的 tag。
   *
   * 呼叫 `PATCH /api/social/publish/<id>/tags` → 後端只改 draft / rejected。
   */
  const saveJobTags = async (job: DraftJob) => {
    const next = tagEdits[job.id];
    if (!Array.isArray(next)) return;

    setSavingTagJobId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}/tags`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags: next }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '儲存分類失敗');
      setTagEdits((prev) => {
        const n = { ...prev };
        delete n[job.id];
        return n;
      });
      await load();
      alert(`✓ 已更新 #${job.id} 的分類`);
    } catch (err: any) {
      setError(err.message || '儲存分類失敗');
    } finally {
      setSavingTagJobId(null);
    }
  };

  /**
   * ⭐ 2026-12-29：儲存**群組**的 tag（一次套用到三個平台的主貼）。
   *
   * 呼叫 `PATCH /api/social/publish/group/<groupId>/tags`
   * → 回覆鏈不參與、只改 draft / rejected（與群組文字／媒體編輯同一套規則）。
   */
  const saveGroupTags = async (groupId: string) => {
    const next = groupTagEdits[groupId];
    if (!Array.isArray(next)) return;

    setSavingGroupTagId(groupId);
    setError(null);
    try {
      const r = await fetch(
        `/api/social/publish/group/${encodeURIComponent(groupId)}/tags`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tags: next }),
        }
      );
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '儲存群組分類失敗');
      setGroupTagEdits((prev) => {
        const n = { ...prev };
        delete n[groupId];
        return n;
      });
      await load();
      alert(`✓ 已更新群組 ${groupId} 的分類（${data.updated} 個平台）`);
    } catch (err: any) {
      setError(err.message || '儲存群組分類失敗');
    } finally {
      setSavingGroupTagId(null);
    }
  };

  /**
   * ⭐ 2026-12-29：群組卡片的「刪除」—— 整組（三平台主貼 + 自回覆）軟關閉。
   *
   * 呼叫 `DELETE /api/social/publish/group/<groupId>`
   * → 後端只 UPDATE（status → 'deleted'），**資料仍保留在 DB**（甘田紅線）。
   *
   * ⚠️ publishing / published 不可刪（那是已送出去的歷史）。
   */
  const removeGroup = async (groupId: string, mainJobs: DraftJob[]) => {
    const locked = mainJobs.some(
      (j) => j.status === 'publishing' || j.status === 'published'
    );
    if (locked) {
      setError('這個群組有貼文正在發布／已發布 → 不可刪除');
      return;
    }
    if (
      !confirm(
        `刪除這則三平台貼文（${mainJobs.map((j) => `#${j.id}`).join(' · ')}）？\n\n` +
          `⚠️ 這會把這則的**三平台主貼與自回覆**全部從佇列移除。\n` +
          `（資料仍保留在 DB，可查可稽核 —— 不是真的刪資料。）\n` +
          `若已核准 → 同時取消它的排程。\n` +
          `發布中／已發布的貼文不能刪。`
      )
    ) {
      return;
    }
    setBusyGroup(groupId);
    setError(null);
    try {
      const r = await fetch(
        `/api/social/publish/group/${encodeURIComponent(groupId)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: '後台手動刪除（整組）' }),
        }
      );
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '刪除失敗');
      alert(`已刪除群組 ${groupId}（${data.deleted} 則）`);
      await load();
    } catch (err: any) {
      setError(err.message || '刪除失敗');
    } finally {
      setBusyGroup(null);
    }
  };

  /**
   * ⭐ 2026-12-28：群組的上傳（圖片 / 影片）。
   *
   * 走同一個上傳 API（/admin/api/social/upload）→ 拿到素材網址
   * → 放進群組的編輯狀態（還沒寫進 DB → 要按「儲存」）。
   */
  const uploadGroupMedia = async (
    groupId: string,
    file: File,
    target: { kind: 'carousel'; index: number } | { kind: 'qr' } | { kind: 'video' }
  ) => {
    setUploadingGroupId(groupId);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch('/admin/api/social/upload', {
        method: 'POST',
        body: fd,
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '上傳失敗');

      setGroupEdits((prev) => {
        // ⚠️ 用 prev 裡的未儲存狀態（避免用到過期 closure 的 groupEdits）
        //    → 第一次上傳時 prev 還是空的 → 退回伺服器版本
        const cur = groupMediaState(groupId, prev[groupId]);
        if (!cur) return prev;
        if (target.kind === 'qr') {
          return { ...prev, [groupId]: { ...cur, qr: data.url } };
        }
        if (target.kind === 'video') {
          return { ...prev, [groupId]: { ...cur, video: data.url } };
        }
        const images = [...cur.images];
        if (target.index < 0 || target.index >= images.length) {
          images.push(data.url);
        } else {
          images[target.index] = data.url;
        }
        return { ...prev, [groupId]: { ...cur, images } };
      });
    } catch (err: any) {
      setError(err.message || '上傳失敗');
    } finally {
      setUploadingGroupId(null);
    }
  };

  /** 觸發群組的檔案選擇框 */
  const pickGroupFile = (
    groupId: string,
    target: { kind: 'carousel'; index: number } | { kind: 'qr' } | { kind: 'video' }
  ) => {
    const input = groupFileInputs.current[groupId];
    if (!input) return;
    input.dataset.target = JSON.stringify(target);
    input.value = '';
    input.click();
  };

  useEffect(() => {
    load();
    loadAssets();
  }, [load, loadAssets]);


  /**
   * ⭐ 2026-12-27：排序 —— 主貼在前，它的自回覆緊接著排在後面。
   *
   * 為什麼要排
   * ----------
   * 原本是「按 created_at」→ 主貼與它的兩則回覆交錯在整個清單裡
   * → 審核台看起來雜亂，也看不出哪則回覆屬於哪則主貼。
   *
   * → 改成：先把所有主貼照原順序排，再把每則主貼的自回覆插在它後面
   *    （回覆之間依「立刻 → 15 分鐘」排）。
   */
  const ordered = useMemo(() => {
    const repliesByParent = new Map<number, DraftJob[]>();
    const parents: DraftJob[] = [];

    // ⭐ 2026-12-27：群組內的 job 由「群組卡片」顯示 → 這裡要排除，
    //    否則同一則內容會出現兩次（Isaac：「同一個內容不要出現兩次」）。
    const inGroup = new Set<string>();
    for (const g of groups.groupList) {
      for (const j of g.jobs) inGroup.add(String(j.id));
    }

    for (const j of filtered) {
      if (inGroup.has(String(j.id))) continue;
      if (j.reply_to_job_id) {
        const list = repliesByParent.get(j.reply_to_job_id) ?? [];
        list.push(j);
        repliesByParent.set(j.reply_to_job_id, list);
      } else {
        parents.push(j);
      }
    }

    // 回覆之間：立刻（afterSeconds 小）在前
    for (const list of repliesByParent.values()) {
      list.sort(
        (a, b) =>
          (a.reply_after_seconds ?? 0) - (b.reply_after_seconds ?? 0) ||
          a.id - b.id
      );
    }

    const out: DraftJob[] = [];
    for (const p of parents) {
      out.push(p);
      const replies = repliesByParent.get(p.id);
      if (replies) out.push(...replies);
    }
    // ⚠️ 找不到主貼的回覆（主貼被刪／被軟關閉）→ 還是顯示，不要讓它消失
    for (const [, list] of repliesByParent) {
      for (const r of list) {
        if (!out.includes(r)) out.push(r);
      }
    }
    return out;
  }, [filtered, groups.groupList]);

  const stats = useMemo(
    () => ({
      all: jobs.length,
      culture: jobs.filter((j) => j.content_type === 'culture').length,
      product: jobs.filter((j) => j.content_type === 'product').length,
      over_limit: jobs.filter(
        (j) => j.text_limit > 0 && j.caption_chars > j.text_limit
      ).length,
      threads: jobs.filter((j) => j.platform === 'threads').length,
      facebook: jobs.filter((j) => j.platform === 'facebook').length,
      instagram: jobs.filter((j) => j.platform === 'instagram').length,
    }),
    [jobs]
  );

  /** 更新某張草稿的編輯狀態 */
  const setEdit = useCallback(
    (id: number, patch: Partial<EditState>) => {
      setEdits((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
    },
    []
  );

  /** 有沒有改動（決定要不要顯示「儲存修改」按鈕的高亮） */
  const isDirty = useCallback(
    (job: DraftJob): boolean => {
      const e = edits[job.id];
      if (!e) return false;
      const { images, qr } = splitImages(job);
      // ⚠️ 比較時用顯示版（已剝 marker），跟編輯狀態同一個基準
      if (e.caption !== displayCaption(job.caption)) return true;
      if (e.qr !== qr) return true;
      if (e.images.length !== images.length) return true;
      if (e.images.some((u, i) => u !== images[i])) return true;
      // ⭐ 影片變動也算未儲存
      const serverVideo = jobVideo(job);
      return (e.video ?? null) !== serverVideo;
    },
    [edits]
  );

  /** 儲存修改 */
  const saveEdit = async (job: DraftJob) => {
    const e = edits[job.id];
    if (!e) return;

    const chars = charLen(e.caption);
    if (job.text_limit > 0 && chars > job.text_limit) {
      setError(
        `草稿 #${job.id} 的文字是 ${chars} 字元，超過 ${job.platform} 上限 ${job.text_limit} 字元 —— 請先縮短再儲存`
      );
      return;
    }

    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caption: e.caption,
          media_urls: e.images,
          qr_code_url: e.qr,
          // ⭐ 影片：有值 → 換成新影片；null 且原本有 → 明確要求移除
          ...(e.video
            ? { media_url: e.video }
            : jobVideo(job)
              ? { remove_media_url: true }
              : {}),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '儲存失敗');
      await load();
    } catch (err: any) {
      setError(err.message || '儲存失敗');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * ⭐ 2026-12-26：上傳媒體（圖片或影片）。
   *
   * target.kind = 'video' → 這是影片的替換（不是配圖）
   * target.kind = 'carousel' → 輪播圖的替換／新增
   * target.kind = 'qr' → 賣場 QR Code
   */
  const uploadMedia = async (
    job: DraftJob,
    file: File,
    target: { kind: 'carousel'; index: number } | { kind: 'qr' } | { kind: 'video' }
  ) => {
    setUploadingId(job.id);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch('/admin/api/social/upload', {
        method: 'POST',
        body: fd,
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '上傳失敗');

      const e = edits[job.id];
      if (!e) return;

      if (target.kind === 'qr') {
        setEdit(job.id, { qr: data.url });
      } else if (target.kind === 'video') {
        // ⭐ 影片獨立於配圖
        setEdit(job.id, { video: data.url });
      } else {
        const images = [...e.images];
        if (target.index < 0 || target.index >= images.length) {
          images.push(data.url);
        } else {
          images[target.index] = data.url;
        }
        setEdit(job.id, { images });
      }
    } catch (err: any) {
      setError(err.message || '上傳失敗');
    } finally {
      setUploadingId(null);
    }
  };

  /** 觸發檔案選擇框 */
  const pickFile = (
    job: DraftJob,
    target: { kind: 'carousel'; index: number } | { kind: 'qr' } | { kind: 'video' }
  ) => {
    const input = fileInputs.current[job.id];
    if (!input) return;
    input.dataset.target = JSON.stringify(target);
    input.value = '';
    input.click();
  };

  /** 從 input 的 dataset 讀出目標（要替換哪一張） */
  const readTarget = useCallback(
    (
      job: DraftJob
    ): { kind: 'carousel'; index: number } | { kind: 'qr' } | { kind: 'video' } | null => {
      const raw = fileInputs.current[job.id]?.dataset.target;
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    []
  );

  /** 檔案選完後的處理 */
  const onFileChosen = async (
    job: DraftJob,
    ev: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = ev.target.files?.[0];
    const target = readTarget(job);
    if (!file || !target) return;
    await uploadMedia(job, file, target);
  };

  /**
   * ⭐ 2026-12-26：刪除影片。
   *
   * 影片是草稿的媒體本體（media_url），刪掉後這則變成純文字貼文。
   * → 編輯狀態把 video 設成 null，儲存時用 remove_media_url 明確告知後端。
   */
  const removeVideo = (job: DraftJob) => {
    if (!confirm('確定要移除這則草稿的影片嗎？\n\n移除後這則會變成純文字貼文。')) {
      return;
    }
    setEdit(job.id, { video: null });
  };

  const approve = async (job: DraftJob) => {
    // 有未儲存的修改 → 先擋下來，避免核准的是舊內容
    if (isDirty(job)) {
      setError(
        `草稿 #${job.id} 有未儲存的修改 —— 請先按「儲存修改」再核准`
      );
      return;
    }

    // ⭐ 2026-12-27：回覆草稿**不排時間**（時間由主貼的發布時間 + 延遲決定）
    //    → 不要求設定排定時間，直接核准。
    const isReply = !!job.reply_to_job_id;

    const raw = schedules[job.id];
    if (!isReply && !raw) {
      setError('請設定排定時間');
      return;
    }
    const when = new Date(raw ?? '');
    if (!isReply) {
      if (Number.isNaN(when.getTime())) {
        setError('排定時間格式無效');
        return;
      }
      if (when.getTime() < Date.now()) {
        setError('排定時間不得早於當下');
        return;
      }
      // 🔴 2026-12-29：擋掉「打字打壞」與「未來太遠」的時間
      //   實測事故：Chrome 的 datetime-local 分段輸入框把「2027/1/1 08:30」
      //   整串吃進年份段 → 值變成 0711-02-02 → 核准時被寫成 2028-02-01
      const guard = validateScheduledFor(when);
      if (!guard.ok) {
        setError(guard.reason ?? '排定時間不合理');
        return;
      }
      if (!looksLikeValidScheduleInput(raw ?? '').ok) {
        setError(
          '排定時間格式不正確 —— 請在「年」「月」「日」「時」「分」各欄分別輸入（不要一次打整串）'
        );
        return;
      }
    }

    // ⭐ 2026-12-27：核准主貼會**連帶核准它的自回覆鏈** → 先告知數量
    const replyCount = jobs.filter(
      (j) => j.reply_to_job_id === job.id && j.status === 'draft'
    ).length;
    if (!isReply && replyCount > 0) {
      const ok = confirm(
        `核准 #${job.id} 會**連帶核准 ${replyCount} 則自回覆**（發文後立刻回 1 則、15 分鐘後再回 1 則）。\n\n` +
          `確定要一起送出嗎？`
      );
      if (!ok) return;
    }

    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          isReply ? {} : { scheduled_for: when.toISOString() }
        ),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '核准失敗');
      const n = Number(data.approvedReplies || 0);
      alert(
        isReply
          ? `✓ 已核准自回覆 #${job.id}`
          : `✓ 已核准 #${job.id}，將於 ${formatTime(when.toISOString())} 發布` +
              (n > 0 ? `（含 ${n} 則自回覆）` : '')
      );
      await load();
    } catch (e: any) {
      setError(e.message || '核准失敗');
    } finally {
      setBusyId(null);
    }
  };

  const reject = async (job: DraftJob) => {
    if (
      !confirm(
        `退回草稿 #${job.id}？\n\n${displayCaption(job.caption || '').slice(0, 60)}`
      )
    ) {
      return;
    }
    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '後台人工退回' }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '退回失敗');
      alert(`已退回 #${job.id}`);
      await load();
    } catch (e: any) {
      setError(e.message || '退回失敗');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
   *
   * → 走 DELETE /api/social/publish/<id>（後端只 UPDATE，不刪資料）
   * → 只有未核准的（draft / rejected / needs_review）可以刪
   */
  const removeDraft = async (job: DraftJob) => {
    if (
      !confirm(
        `刪除草稿 #${job.id}？\n\n${displayCaption(job.caption || '').slice(0, 60)}\n\n` +
          `⚠️ 這只是把它從佇列移除（資料仍保留在 DB，可查可稽核）。\n` +
          `若已核准 → 同時取消它的排程。\n` +
          `發布中／已發布的貼文不能刪。`
      )
    ) {
      return;
    }
    setBusyId(job.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${job.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '後台手動刪除' }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '刪除失敗');
      alert(`已刪除 #${job.id}`);
      await load();
    } catch (e: any) {
      setError(e.message || '刪除失敗');
    } finally {
      setBusyId(null);
    }
  };

  /** 圖片左右移動 */
  const moveImage = (job: DraftJob, index: number, dir: -1 | 1) => {
    const e = edits[job.id];
    if (!e) return;
    const next = [...e.images];
    const to = index + dir;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    setEdit(job.id, { images: next });
  };

  const removeImage = (job: DraftJob, index: number) => {
    const e = edits[job.id];
    if (!e) return;
    const next = [...e.images];
    next.splice(index, 1);
    setEdit(job.id, { images: next });
  };

  const FILTERS: { key: Filter; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: stats.all },
    { key: 'culture', label: '文化篇', count: stats.culture },
    { key: 'product', label: '產品篇', count: stats.product },
    { key: 'over_limit', label: '超出字數', count: stats.over_limit },
    { key: 'platform_threads', label: 'Threads', count: stats.threads },
    { key: 'platform_facebook', label: 'Facebook', count: stats.facebook },
    { key: 'platform_instagram', label: 'Instagram', count: stats.instagram },
  ];

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <div className="mx-auto max-w-5xl">
        <header className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">社群貼文審核台</h1>
            <p className="mt-1 text-sm text-gray-600">
              等待人工裁決的貼文。<strong>未按「核准」不會有任何內容被送出去。</strong>
              文字與配圖都可以先改、改完按「儲存修改」，再排定時間核准。
            </p>
          </div>
          <div className="flex gap-2">
            <a
              href="/admin/social/calendar"
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              📅 行事曆
            </a>
            <button
              onClick={load}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              重新載入
            </button>
          </div>
        </header>

        {/* 篩選列 */}
        <div className="mb-5 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={
                filter === f.key
                  ? 'rounded-full bg-gray-900 px-3.5 py-1.5 text-sm font-medium text-white'
                  : 'rounded-full border border-gray-300 bg-white px-3.5 py-1.5 text-sm text-gray-700 hover:bg-gray-50'
              }
            >
              {f.label} ({f.count})
            </button>
          ))}
        </div>

        {/* ── ⭐ 2026-12-29：依 tag（分類）篩選 ──
         *
         * Isaac：「web 加 tag 待核準, 作為分類」
         * → tag 就是審核台的分類依據 → 要能依 tag 篩出「只看某一類」。
         *
         * ⚠️ 點同一個 tag 再一次 → 取消篩選（回到全部）。
         */}
        {tagStats.length > 0 && (
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-gray-500">
              依分類篩選：
            </span>
            {tagStats.map(({ tag, count }) => (
              <button
                key={tag}
                onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                title={
                  tagFilter === tag
                    ? '再點一次取消篩選'
                    : `只看有「${tag}」分類的貼文`
                }
                className={
                  tagFilter === tag
                    ? 'rounded-full bg-indigo-600 px-3 py-1 text-xs font-medium text-white'
                    : 'rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-100'
                }
              >
                #{tag} ({count})
              </button>
            ))}
            {tagFilter && (
              <button
                onClick={() => setTagFilter(null)}
                className="rounded-full border border-gray-300 bg-white px-3 py-1 text-xs text-gray-600 hover:bg-gray-50"
              >
                ✕ 清除篩選
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-gray-500">載入中…</p>
        ) : filtered.length === 0 ? (
          <div className="rounded-md border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">
            沒有符合條件的草稿。
          </div>
        ) : (
          <ul className="space-y-4">
            {/*
             * ⭐ 2026-12-27：群組卡片（同一則內容的三平台合成一張 → 勾選、一次核准）
             *
             * Isaac：「同一個內容不要出現兩次」
             *       「三個平台做成勾選來選擇就好了，不用同一個內容被核准三次」
             */}
            {groups.groupList.map((g) => {
              const constraint = groupConstraint[g.groupId];
              const selected = groupSelection[g.groupId] ?? [];
              const gBusy = busyGroup === g.groupId;
              const mainJobs = g.jobs.filter((j) => !j.reply_to_job_id);
              const replyJobs = g.jobs.filter((j) => j.reply_to_job_id);
              // 群組的排定時間：用第一個主貼的
              const gJob = mainJobs[0] ?? g.jobs[0];
              const gRaw = schedules[gJob?.id] ?? '';
              const gWhen = new Date(gRaw);
              const gInvalid =
                !gRaw || Number.isNaN(gWhen.getTime()) || gWhen.getTime() < Date.now();
              // 🔴 2026-12-29：即時擋掉「打字打壞」的排程時間
              //   實測事故：Chrome 的 datetime-local 分段輸入框，
              //   把「2027/1/1 08:30」整串吃進年份段 → 值變成 0711-02-02
              //   → 核准時被寫成 2028-02-01，貼文排到兩年後永不發
              //   → 這裡在按下核准之前就顯示警告（後端也有一道硬閘門）
              const gGuard = validateScheduledFor(gWhen);
              const gTooFar = !gInvalid && !gGuard.ok;
              const gFormatBad = !gInvalid && !looksLikeValidScheduleInput(gRaw);
              // 群組內有未儲存修改 → 不能核准
              // ⚠️ ⭐ 2026-12-29：媒體（groupEdits）**或**文字（groupCaptionEdits）
              //    任一邊有未儲存修改 → 都不能核准
              //    （避免「核准時看到的」跟「實際發出去的」不一致）
              const gDirty =
                g.jobs.some((j) => isDirty(j)) ||
                isGroupCaptionDirty(g.groupId);

              return (
                <li
                  key={g.groupId}
                  className="rounded-lg border-2 border-indigo-200 bg-white p-5 shadow-sm"
                >
                  {/* ── 群組標頭 ── */}
                  <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-indigo-600 px-2 py-1 font-medium text-white">
                      三平台
                    </span>
                    <span className="rounded bg-gray-900 px-2 py-1 font-medium text-white">
                      {mainJobs.map((j) => `#${j.id}`).join(' · ')}
                    </span>
                    <span
                      className={
                        gJob?.content_type === 'culture'
                          ? 'rounded bg-emerald-100 px-2 py-1 font-medium text-emerald-800'
                          : 'rounded bg-amber-100 px-2 py-1 font-medium text-amber-800'
                      }
                    >
                      {gJob?.content_type === 'culture' ? '文化篇' : '產品篇'}
                    </span>
                    <span className="text-gray-500">
                      建立於 {formatTime(gJob?.created_at)}
                    </span>
                  </div>

                  {/* ── 平台勾選（最大公因數限制） ── */}
                  <div className="mb-4 rounded border border-indigo-100 bg-indigo-50/50 p-3">
                    <div className="mb-2 text-xs font-medium text-gray-700">
                      要發到哪些平台？（勾選後一次核准，不用一個一個按）
                    </div>
                    <div className="flex flex-wrap gap-3">
                      {g.platforms.map((p) => {
                        const lim = PLATFORM_LIMIT[p];
                        const job = mainJobs.find((j) => j.platform === p);
                        const checked = selected.includes(p);
                        const alreadyApproved = job?.status === 'approved';
                        return (
                          <label
                            key={p}
                            className={`flex cursor-pointer items-center gap-2 rounded border px-3 py-1.5 text-sm ${
                              checked
                                ? 'border-indigo-400 bg-white text-indigo-900'
                                : 'border-gray-200 bg-gray-50 text-gray-500'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={alreadyApproved}
                              onChange={() => toggleGroupPlatform(g.groupId, p)}
                              className="h-4 w-4 rounded border-gray-300"
                            />
                            <span className="font-medium">
                              {PLATFORM_LABEL[p] ?? p}
                            </span>
                            <span className="text-[11px] text-gray-500">
                              ≤{lim.maxChars}字 / ≤{lim.maxImages}圖
                              {lim.requiresMedia ? ' · 需媒體' : ''}
                            </span>
                            {alreadyApproved && (
                              <span className="rounded bg-green-100 px-1 text-[10px] font-medium text-green-700">
                                已核准
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>

                    {/* ── ⭐ 2026-12-28：群組媒體編輯（三平台共用一份配圖）──
                     *
                     * 為什麼需要這個區塊
                     * ------------------
                     * Isaac：「貼文沒法加圖片/影片」
                     *
                     * 實測：審核台的**群組卡片**（三平台勾選那張）
                     *   原本完全沒有媒體編輯 UI
                     *   → 單篇卡片有「+ 新增配圖 / 🗂 從素材庫選 / 上傳影片 / 儲存修改」
                     *   → 群組卡片一個都沒有
                     *   → 48 筆待處理草稿裡有 29 筆在群組裡 → 全部沒辦法加圖。
                     *
                     * → 現在群組也有完整的媒體編輯（一次套用到三個平台）。
                     */}
                    {(() => {
                      // 群組的媒體現況：取第一個主貼（有編輯狀態就用編輯狀態）
                      const baseJob = mainJobs[0];
                      if (!baseJob) return null;

                      const ge = groupEdits[g.groupId];
                      // ⚠️ effectiveImages() **已經包含 QR**（後端算好的完整清單）
                      //    → 這裡要用 splitImages() 拆開，否則 QR 會被算兩次。
                      const baseSplit = splitImages(baseJob);
                      const gImages = ge ? ge.images : baseSplit.images;
                      const gQr = ge ? ge.qr : baseSplit.qr;
                      const gVideo = ge ? ge.video : jobVideo(baseJob);
                      const gDirty = !!ge;
                      const gUploading = uploadingGroupId === g.groupId;
                      const gSaving = savingGroupId === g.groupId;
                      const gHasApproved = mainJobs.some(
                        (j) => j.status === 'approved'
                      );

                      return (
                        <div className="mb-3 rounded border border-indigo-200 bg-white p-3">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-gray-700">
                              配圖（{gImages.length + (gQr ? 1 : 0)} 張，依序發布 · 三平台共用）
                            </span>
                            <div className="flex flex-wrap gap-2">
                              <button
                                onClick={() =>
                                  pickGroupFile(g.groupId, {
                                    kind: 'carousel',
                                    index: -1,
                                  })
                                }
                                disabled={gUploading || gHasApproved}
                                className="rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                              >
                                + 新增配圖
                              </button>
                              <button
                                onClick={() =>
                                  setPickingAssetForGroup(
                                    pickingAssetForGroup === g.groupId
                                      ? null
                                      : g.groupId
                                  )
                                }
                                disabled={gHasApproved}
                                className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                              >
                                🗂 從素材庫選
                              </button>
                              <button
                                onClick={() =>
                                  pickGroupFile(g.groupId, { kind: 'video' })
                                }
                                disabled={gUploading || gHasApproved}
                                className="rounded border border-purple-300 bg-purple-50 px-2 py-1 text-xs font-medium text-purple-800 hover:bg-purple-100 disabled:opacity-50"
                              >
                                {gVideo ? '替換影片' : '+ 上傳影片'}
                              </button>
                            </div>
                          </div>

                          {/* ── 素材庫面板（群組版）── */}
                          {pickingAssetForGroup === g.groupId && (
                            <div className="mb-3 rounded border border-indigo-200 bg-indigo-50/50 p-3">
                              <div className="mb-2 flex items-center justify-between text-xs">
                                <span className="font-medium text-indigo-900">
                                  素材庫（{assets.length} 張已上傳的圖片）
                                </span>
                                <button
                                  onClick={() => setPickingAssetForGroup(null)}
                                  className="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-600"
                                >
                                  關閉
                                </button>
                              </div>
                              {assets.length === 0 ? (
                                <p className="text-xs text-gray-500">
                                  素材庫是空的 —— 先上傳圖片，或按「+ 新增配圖」上傳。
                                </p>
                              ) : (
                                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                                  {assets.map((a) => {
                                    // ⚠️ 2026-12-28：素材庫混有影片
                                    //    → 影片用 <video> 顯示（<img src=mp4> 是空白方塊）
                                    //    → 影片不能被選來當配圖（輪播只吃圖片）
                                    const isVid = isVideoAsset(a);
                                    return (
                                    <div
                                      key={`${a.source}-${a.id}-${a.filename}`}
                                      className="group relative"
                                    >
                                      {isVid ? (
                                        <video
                                          src={a.url}
                                          className="h-20 w-full rounded border border-gray-200 bg-white object-cover"
                                          muted
                                          playsInline
                                          preload="metadata"
                                        />
                                      ) : (
                                        <img
                                          src={a.url}
                                          alt={a.filename}
                                          className="h-20 w-full rounded border border-gray-200 bg-white object-cover"
                                        />
                                      )}
                                      {a.source === 'static' && (
                                        <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[8px] text-white">
                                          靜態
                                        </span>
                                      )}
                                      {isVid && (
                                        <span className="absolute right-1 top-1 rounded bg-purple-600 px-1 text-[8px] text-white">
                                          影片
                                        </span>
                                      )}
                                      <div className="mt-1 flex gap-1">
                                        {isVid ? (
                                          <button
                                            onClick={() => {
                                              // 影片不是配圖 → 只能設為「影片本身」
                                              const cur = groupMediaState(
                                                g.groupId,
                                                groupEdits[g.groupId]
                                              );
                                              if (!cur) return;
                                              setGroupEdits((prev) => ({
                                                ...prev,
                                                [g.groupId]: {
                                                  ...cur,
                                                  video: a.url,
                                                },
                                              }));
                                              setPickingAssetForGroup(null);
                                            }}
                                            className="flex-1 rounded bg-purple-600 px-1 py-0.5 text-[10px] font-medium text-white hover:bg-purple-700"
                                            title="設為影片（不是配圖）"
                                          >
                                            設為影片
                                          </button>
                                        ) : (
                                          <>
                                        <button
                                          onClick={() =>
                                            applyAssetToGroup(
                                              g.groupId,
                                              a.url,
                                              'replace'
                                            )
                                          }
                                          className="flex-1 rounded bg-indigo-600 px-1 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700"
                                          title="取代全部配圖"
                                        >
                                          取代
                                        </button>
                                        <button
                                          onClick={() =>
                                            applyAssetToGroup(
                                              g.groupId,
                                              a.url,
                                              'append'
                                            )
                                          }
                                          className="flex-1 rounded border border-indigo-300 bg-white px-1 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-50"
                                          title="加到最後"
                                        >
                                          加圖
                                        </button>
                                          </>
                                        )}
                                      </div>
                                      <p
                                        className="mt-0.5 truncate text-[9px] text-gray-400"
                                        title={a.filename}
                                      >
                                        {a.filename}
                                      </p>
                                    </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}

                          {/* ── 配圖縮圖列 ── */}
                          {gImages.length === 0 && !gQr && !gVideo ? (
                            <p className="rounded border border-dashed border-gray-300 p-3 text-center text-xs text-gray-500">
                              沒有配圖（純文字貼文）
                            </p>
                          ) : (
                            <div className="mb-2 flex flex-wrap gap-2">
                              {gImages.map((u, i) => (
                                <div
                                  key={`${u}-${i}`}
                                  className="relative h-16 w-16 overflow-hidden rounded border border-gray-200 bg-gray-50"
                                >
                                  <img
                                    src={u}
                                    alt={`配圖 ${i + 1}`}
                                    className="h-full w-full object-cover"
                                  />
                                  <span className="absolute left-0 top-0 rounded-br bg-black/60 px-1 text-[9px] text-white">
                                    {i + 1}
                                  </span>
                                  <button
                                    onClick={() =>
                                      setGroupEdits((prev) => {
                                        // ⚠️ 退回伺服器版本（第一次點 ✕ 時 prev 還是空的）
                                        const cur = groupMediaState(
                                          g.groupId,
                                          prev[g.groupId]
                                        );
                                        if (!cur) return prev;
                                        return {
                                          ...prev,
                                          [g.groupId]: {
                                            ...cur,
                                            images: cur.images.filter(
                                              (_, x) => x !== i
                                            ),
                                          },
                                        };
                                      })
                                    }
                                    className="absolute right-0 top-0 rounded-bl bg-red-500 px-1 text-[10px] font-bold text-white"
                                    title="移除這張"
                                  >
                                    ✕
                                  </button>
                                </div>
                              ))}
                              {gQr && (
                                <div
                                  className="relative h-16 w-16 overflow-hidden rounded border border-amber-300 bg-amber-50"
                                  title="賣場 QR Code（最後一張）"
                                >
                                  <img
                                    src={gQr}
                                    alt="QR Code"
                                    className="h-full w-full object-cover"
                                  />
                                  <span className="absolute left-0 top-0 rounded-br bg-amber-500 px-1 text-[9px] font-bold text-white">
                                    QR
                                  </span>
                                  <button
                                    onClick={() =>
                                      setGroupEdits((prev) => {
                                        // ⚠️ 退回伺服器版本（第一次點 ✕ 時 prev 還是空的）
                                        const cur = groupMediaState(
                                          g.groupId,
                                          prev[g.groupId]
                                        );
                                        if (!cur) return prev;
                                        return {
                                          ...prev,
                                          [g.groupId]: {
                                            ...cur,
                                            qr: null,
                                          },
                                        };
                                      })
                                    }
                                    className="absolute right-0 top-0 rounded-bl bg-red-500 px-1 text-[10px] font-bold text-white"
                                    title="移除 QR"
                                  >
                                    ✕
                                  </button>
                                </div>
                              )}
                              {gVideo && (
                                <div
                                  className="relative h-16 w-16 overflow-hidden rounded border border-purple-300 bg-purple-50"
                                  title="影片（不當配圖）"
                                >
                                  <video
                                    src={gVideo}
                                    className="h-full w-full object-cover"
                                    muted
                                    playsInline
                                    preload="metadata"
                                  />
                                  <span className="absolute left-0 top-0 rounded-br bg-purple-500 px-1 text-[9px] font-bold text-white">
                                    影片
                                  </span>
                                  <button
                                    onClick={() =>
                                      setGroupEdits((prev) => {
                                        // ⚠️ 退回伺服器版本（第一次點 ✕ 時 prev 還是空的）
                                        const cur = groupMediaState(
                                          g.groupId,
                                          prev[g.groupId]
                                        );
                                        if (!cur) return prev;
                                        return {
                                          ...prev,
                                          [g.groupId]: {
                                            ...cur,
                                            video: null,
                                          },
                                        };
                                      })
                                    }
                                    className="absolute right-0 top-0 rounded-bl bg-red-500 px-1 text-[10px] font-bold text-white"
                                    title="移除影片"
                                  >
                                    ✕
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* ── 儲存群組媒體 ── */}
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => saveGroupMedia(g.groupId)}
                              disabled={!gDirty || gSaving || gHasApproved}
                              className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300"
                            >
                              {gSaving ? '儲存中…' : '💾 儲存群組媒體'}
                            </button>
                            {gDirty && (
                              <span className="rounded bg-orange-100 px-2 py-1 text-[10px] font-medium text-orange-800">
                                有未儲存的媒體修改
                              </span>
                            )}
                            {gHasApproved && (
                              <span className="text-[10px] text-gray-500">
                                部分平台已核准 → 不能再改媒體（避免核准內容與實際不符）
                              </span>
                            )}
                            <span className="text-[10px] text-gray-500">
                              儲存後三個平台的配圖會一起更新
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {/* ── 共同限制檢查結果 ── */}
                    {constraint && (
                      <div
                        className={`mt-2 rounded px-2 py-1.5 text-xs ${
                          constraint.ok
                            ? 'bg-green-50 text-green-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {constraint.ok ? (
                          <>
                            ✓ 符合共同限制：文字 {constraint.chars}/
                            {constraint.maxChars} 字 · 媒體 {constraint.images}/
                            {constraint.maxImages} 個
                            {constraint.needsMedia ? ' · 需媒體 ✓' : ''}
                          </>
                        ) : (
                          <>✗ {constraint.reason}（無法核准整組）</>
                        )}
                      </div>
                    )}

                    {/* ── 排定時間 + 核准 ── */}
                    <div className="mt-3 flex flex-wrap items-end gap-3">
                      <label className="flex flex-col text-xs text-gray-600">
                        排定發布時間（三平台同一時間）
                        <input
                          type="datetime-local"
                          value={gRaw}
                          onChange={(ev) =>
                            setSchedules((s) => ({
                              ...s,
                              [gJob.id]: ev.target.value,
                            }))
                          }
                          className="mt-1 rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                        />
                      </label>
                      <button
                        onClick={() =>
                          approveGroup(
                            g.groupId,
                            selected,
                            new Date(gRaw).toISOString()
                          )
                        }
                        disabled={
                          gBusy ||
                          gInvalid ||
                          gTooFar ||
                          gFormatBad ||
                          gDirty ||
                          selected.length === 0 ||
                          (constraint && !constraint.ok)
                        }
                        className="rounded bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300"
                      >
                        {gBusy
                          ? '核准中…'
                          : `✓ 一次核准 ${selected.length} 個平台`}
                      </button>
                      {gDirty && (
                        <span className="rounded bg-orange-100 px-2 py-1 text-xs font-medium text-orange-800">
                          有未儲存的修改 —— 請先按「儲存修改」
                        </span>
                      )}
                      {gInvalid && (
                        <span className="text-xs text-red-600">
                          排定時間無效或早於當下
                        </span>
                      )}
                      {/* 🔴 2026-12-29：打字打壞的排程時間 → 明確提示
                       *
                       * 實測事故：Chrome 的 datetime-local 分段輸入框，
                       * 把「2027/1/1 08:30」整串吃進年份段 → 值變成 0711-02-02
                       * → 核准時被寫成 2028-02-01（兩年後）→ 貼文永遠不會發
                       * → 這裡即時擋下並說明要怎麼改 */}
                      {gFormatBad && (
                        <span className="text-xs text-red-600">
                          ⚠️ 排定時間格式不正確 —— 請在「年」「月」「日」
                          「時」「分」各欄分別輸入（不要一次打整串）
                        </span>
                      )}
                      {gTooFar && (
                        <span className="text-xs text-red-600">
                          ⚠️ {gGuard.reason}
                        </span>
                      )}
                      {/* ── ⭐ 2026-12-29 Isaac：「對三平台貼文要可以刪除」 ──
                       *
                       * 單篇卡片有「刪除」按鈕，但群組卡片（三平台勾選那張）
                       * 原本**完全沒有刪除入口**
                       * → 實測 162 筆草稿裡 117 筆（72%）在群組裡
                       * → Isaac 看到一張卡片代表三平台，卻沒辦法把整組刪掉。
                       *
                       * ⚠️ 這是 soft-close（後端只 UPDATE status → 'deleted'，
                       *    caption / media / 簽章完整保留，可查可稽核）。
                       * ⚠️ 群組內有 publishing / published 的 → 不可刪
                       *    （那是已送出去的歷史）。
                       */}
                      {mainJobs.some(
                        (j) =>
                          j.status === 'publishing' || j.status === 'published'
                      ) ? (
                        <span
                          className="rounded-md border border-gray-200 bg-gray-50 px-4 py-2 text-sm font-medium text-gray-400"
                          title="發布中／已發布的貼文不可刪除 —— 那是已送出去的歷史"
                        >
                          不可刪除
                        </span>
                      ) : (
                        <button
                          onClick={() => removeGroup(g.groupId, mainJobs)}
                          disabled={gBusy}
                          className="rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                          title="把這則的三平台主貼與自回覆從佇列移除（資料仍保留在 DB）"
                        >
                          刪除這則（三平台）
                        </button>
                      )}
                    </div>
                  </div>

                  {/* ── ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」 ──
                   *
                   * 群組卡片：tag 一次套用到群組內所有平台的主貼
                   * （走 PATCH /api/social/publish/group/<groupId>/tags）
                   * → 不用一個平台一個平台點。
                   *
                   * ⚠️ 已核准的平台不能改分類
                   *    （否則「實際發出去的」與「核准時看到的」不一致）。
                   */}
                  <div className="mt-3">
                    <TagEditor
                      title="分類標籤（三平台一起套用）"
                      tags={groupTagsValue(g.groupId, mainJobs)}
                      readOnly={mainJobs.some((j) => j.status === 'approved')}
                      saving={busyGroup === g.groupId}
                      savingLabel="💾 儲存群組分類"
                      dirty={isGroupTagDirty(g.groupId, mainJobs)}
                      onToggle={(tag) => toggleGroupTag(g.groupId, mainJobs, tag)}
                      onAddCustom={(raw) =>
                        addCustomGroupTag(g.groupId, mainJobs, raw)
                      }
                      onSave={() => saveGroupTags(g.groupId)}
                    />
                  </div>

                  {/* ── ⭐ 2026-12-29：各平台的文案（**可編輯**，顯示字數） ──
                   *
                   * 為什麼需要這個區塊
                   * ------------------
                   * Isaac：「web 的文字內容不能修改」
                   *
                   * 原本這裡是唯讀的 <p>{displayCaption(j.caption)}</p>
                   * → 群組卡片（三平台勾選那張）完全沒有文字編輯 UI
                   * → 單篇卡片能改文字、群組卡片不能
                   * → 實測 162 筆草稿裡 117 筆帶 content_group_id（72%）都改不了。
                   *
                   * → 現在每個平台都有 textarea，改完按「儲存群組文字」一次寫入。
                   *    （⚠️ 保留原有的字數、媒體張數、status 標籤資訊）
                   */}
                  <div className="space-y-3">
                    {mainJobs.map((j) => {
                      // ⭐ 2026-12-29：顯示「目前編輯中的文字」
                      //    （沒未儲存修改 → 退回伺服器版本，已剝掉 [TH] marker）
                      const jCaption = groupCaptionValue(
                        g.groupId,
                        j.platform,
                        j.caption
                      );
                      const jc = charLen(jCaption);
                      const jLimit = PLATFORM_LIMIT[j.platform];
                      const jOver = jc > jLimit.maxChars;
                      // ⭐ 2026-12-28：媒體張數要含 QR（QR 是最後一張圖）
                      //    且優先用群組的編輯狀態（未儲存時也要即時顯示）
                      const gGe = groupEdits[g.groupId];
                      const jMedia = gGe
                        ? gGe.images.length + (gGe.qr ? 1 : 0)
                        : effectiveImages(j).length;
                      // ⭐ 2026-12-29：已核准的平台不可編輯（比照單篇卡片）
                      const jReadOnly = j.status === 'approved';
                      return (
                        <div
                          key={j.id}
                          className="rounded border border-gray-200 bg-gray-50/60 p-3"
                        >
                          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded bg-blue-100 px-2 py-0.5 font-medium text-blue-800">
                              {PLATFORM_LABEL[j.platform] ?? j.platform}
                            </span>
                            <span className="font-mono text-gray-500">#{j.id}</span>
                            <span
                              className={
                                jOver
                                  ? 'font-semibold text-red-700'
                                  : 'text-gray-500'
                              }
                            >
                              {jc} / {jLimit.maxChars} 字元
                              {jOver && ' ← 超出該平台上限'}
                            </span>
                            <span className="text-gray-500">
                              媒體 {jMedia} 張
                              {jMedia > jLimit.maxImages && ' ← 超出'}
                              {jLimit.requiresMedia && jMedia === 0 && (
                                <span className="font-semibold text-red-700">
                                  {' '}
                                  ← 需媒體
                                </span>
                              )}
                            </span>
                            <span className="rounded bg-gray-100 px-2 py-0.5 text-gray-700">
                              {j.status}
                            </span>
                          </div>
                          {/* ⭐ 2026-12-29：唯讀預覽 → 可編輯 textarea */}
                          <textarea
                            value={jCaption}
                            onChange={(ev) =>
                              setGroupCaptionEdits((prev) => ({
                                ...prev,
                                [g.groupId]: {
                                  ...(prev[g.groupId] ?? {}),
                                  [j.platform]: ev.target.value,
                                },
                              }))
                            }
                            rows={6}
                            readOnly={jReadOnly}
                            className={
                              jOver
                                ? 'w-full rounded border border-red-400 bg-red-50 p-3 font-mono text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-300'
                                : jReadOnly
                                  ? 'w-full cursor-not-allowed rounded border border-gray-200 bg-gray-50 p-3 font-mono text-sm text-gray-500'
                                  : 'w-full rounded border border-gray-300 bg-white p-3 font-mono text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-300'
                            }
                            placeholder="貼文文字…"
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* ── ⭐ 2026-12-29：儲存群組文字 ── */}
                  {(() => {
                    const gCaptionDirty = isGroupCaptionDirty(g.groupId);
                    const gCaptionSaving =
                      savingGroupCaptionId === g.groupId;
                    // 已核准的平台不能改（否則「實際發出去的」≠「核准時看到的」）
                    const gHasApproved = mainJobs.some(
                      (j) => j.status === 'approved'
                    );
                    return (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => saveGroupCaption(g.groupId)}
                          disabled={
                            !gCaptionDirty || gCaptionSaving || gHasApproved
                          }
                          className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300"
                        >
                          {gCaptionSaving
                            ? '儲存中…'
                            : '💾 儲存群組文字'}
                        </button>
                        {gCaptionDirty && (
                          <span className="rounded bg-orange-100 px-2 py-1 text-[10px] font-medium text-orange-800">
                            有未儲存的文字修改
                          </span>
                        )}
                        {gHasApproved && (
                          <span className="text-[10px] text-gray-500">
                            部分平台已核准 → 不能再改文字（避免核准內容與實際不符）
                          </span>
                        )}
                        <span className="text-[10px] text-gray-500">
                          儲存後三個平台的文案會一起更新（不會發布）
                        </span>
                      </div>
                    );
                  })()}

                  {/* ── 自回覆（回覆鏈） ── */}
                  {replyJobs.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
                      {replyJobs.map((j) => (
                        <div
                          key={j.id}
                          className="rounded border-l-4 border-l-purple-300 bg-purple-50/40 p-2 text-xs"
                        >
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <span className="font-medium text-purple-800">
                              ↩ 自回覆 #{j.id}
                            </span>
                            <span className="text-gray-500">
                              {j.platform} ·{' '}
                              {j.reply_after_seconds === 0
                                ? '發文後立刻'
                                : `發文後 ${Math.round(
                                    (j.reply_after_seconds ?? 0) / 60
                                  )} 分鐘`}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap text-gray-700">
                            {displayCaption(j.caption)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* ── ⭐ 2026-12-28：群組的隱藏檔案輸入 ── */}
                  <input
                    ref={(el) => {
                      groupFileInputs.current[g.groupId] = el;
                    }}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                    className="hidden"
                    onChange={async (ev) => {
                      const file = ev.target.files?.[0];
                      const raw =
                        groupFileInputs.current[g.groupId]?.dataset.target;
                      ev.target.value = '';
                      if (!file || !raw) return;
                      let target:
                        | { kind: 'carousel'; index: number }
                        | { kind: 'qr' }
                        | { kind: 'video' };
                      try {
                        target = JSON.parse(raw);
                      } catch {
                        return;
                      }
                      await uploadGroupMedia(g.groupId, file, target);
                    }}
                  />
                </li>
              );
            })}

            {/* 單篇草稿（沒有群組的） */}
            {ordered.map((job) => {
              const busy = busyId === job.id;
              const uploading = uploadingId === job.id;
              const e = edits[job.id];
              const dirty = isDirty(job);
              const chars = e ? charLen(e.caption) : job.caption_chars;
              const over = job.text_limit > 0 && chars > job.text_limit;
              /**
               * ⚠️ 審核台只顯示 draft（API 層已過濾 rejected 的系統清退殘留），
               *    所以這裡每一筆都是「還能核准」的 → 超標就是真的要擋。
               */
              const images = e?.images ?? [];
              const qr = e?.qr ?? null;

              return (
                <li
                  key={job.id}
                  className={`rounded-lg border p-5 shadow-sm ${
                    job.reply_to_job_id
                      ? 'border-l-4 border-l-purple-400 border-gray-200 bg-white'
                      : 'border-gray-200 bg-white'
                  }`}
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-gray-900 px-2 py-1 font-medium text-white">
                      #{job.id}
                    </span>
                    <span className="rounded bg-blue-100 px-2 py-1 font-medium text-blue-800">
                      {PLATFORM_LABEL[job.platform] ?? job.platform}
                    </span>
                    <span
                      className={
                        job.content_type === 'culture'
                          ? 'rounded bg-emerald-100 px-2 py-1 font-medium text-emerald-800'
                          : job.content_type === 'reply'
                            ? 'rounded bg-purple-100 px-2 py-1 font-medium text-purple-800'
                            : 'rounded bg-amber-100 px-2 py-1 font-medium text-amber-800'
                      }
                    >
                      {job.content_type === 'reply'
                        ? '自回覆'
                        : CONTENT_LABEL[job.content_type] ?? job.content_type}
                    </span>
                    {/* ⭐ 2026-12-27：自回覆的歸屬與時機 */}
                    {job.reply_to_job_id && (
                      <span
                        className="rounded bg-purple-50 px-2 py-1 font-medium text-purple-700"
                        title={`回覆 #${job.reply_to_job_id}`}
                      >
                        ↩ 回覆 #{job.reply_to_job_id} ·{' '}
                        {job.reply_after_seconds === 0
                          ? '發文後立刻'
                          : `發文後 ${Math.round(
                              (job.reply_after_seconds ?? 0) / 60
                            )} 分鐘`}
                      </span>
                    )}
                    <span className="rounded bg-gray-100 px-2 py-1 text-gray-700">
                      {job.status}
                    </span>
                    {images.length > 1 && (
                      <span className="rounded bg-purple-100 px-2 py-1 font-medium text-purple-800">
                        輪播 {images.length} 張
                      </span>
                    )}
                    {dirty && (
                      <span className="rounded bg-orange-100 px-2 py-1 font-medium text-orange-800">
                        有未儲存的修改
                      </span>
                    )}
                    <span className="text-gray-500">
                      建立於 {formatTime(job.created_at)}
                    </span>
                    {job.scheduled_for && (
                      <span className="text-gray-500">
                        · 原排定 {formatTime(job.scheduled_for)}
                      </span>
                    )}
                  </div>

                  {/* ⭐ 貼文文字（可編輯）+ 位元組計數 */}
                  <div className="mb-4">
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-gray-600">
                        貼文文字（可直接修改）
                      </span>
                      <span
                        className={
                          over
                            ? 'font-semibold text-red-700'
                            : 'text-gray-500'
                        }
                      >
                        {chars} / {job.text_limit || '∞'} 字元
                        {over && ' ← 超過上限，無法核准'}
                      </span>
                    </div>
                    <textarea
                      value={e?.caption ?? displayCaption(job.caption)}
                      onChange={(ev) =>
                        setEdit(job.id, { caption: ev.target.value })
                      }
                      rows={8}
                      readOnly={job.status === 'approved'}
                      className={
                        over
                          ? 'w-full rounded border border-red-400 bg-red-50 p-3 font-mono text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-300'
                          : job.status === 'approved'
                            ? 'w-full cursor-not-allowed rounded border border-gray-200 bg-gray-50 p-3 font-mono text-sm text-gray-500'
                            : 'w-full rounded border border-gray-300 bg-white p-3 font-mono text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-300'
                      }
                      placeholder="貼文文字…"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      ⚠️ 2026-12-26 實測：Threads 的 500 是「字元」不是「位元組」——中文可放滿 500 字。
                      超過上限會被擋下（不會自動截斷）。
                    </p>
                  </div>

                  {/* ── ⭐ 2026-12-29 Isaac：「web 加 tag 待核準, 作為分類」 ──
                   *
                   * 單篇卡片：tag 編輯（走 PATCH /api/social/publish/<id>/tags）
                   * ⚠️ 已核准的貼文只能唯讀顯示（不能改）。
                   */}
                  <div className="mb-4">
                    <TagEditor
                      title="分類標籤"
                      tags={jobTagsValue(job)}
                      readOnly={job.status === 'approved'}
                      saving={savingTagJobId === job.id}
                      savingLabel="💾 儲存分類"
                      dirty={isTagDirty(job)}
                      onToggle={(tag) => toggleJobTag(job, tag)}
                      onAddCustom={(raw) => addCustomJobTag(job, raw)}
                      onSave={() => saveJobTags(job)}
                    />
                  </div>

                  {/* ⭐ 配圖（可替換／刪除／調順序） */}
                  <div className="mb-4">
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-gray-600">
                        配圖（{images.length + (qr ? 1 : 0)} 張，依序發布）
                      </span>
                      {images.some((u) => isVideoUrl(u)) ? (
                        /* 影片不進配圖（下方影片區塊可替換／刪除） */
                        <span className="text-[10px] text-gray-500">
                          影片不當配圖（見下方影片區塊）
                        </span>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            onClick={() => pickFile(job, { kind: 'carousel', index: -1 })}
                            disabled={uploading}
                            className="rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            + 新增配圖
                          </button>
                          {/*
                           * ⭐ 2026-12-27 Isaac：「上傳過的圖片可以對應就拿出來用」
                           * → 從素材庫（social_media_assets）挑既有圖片
                           */}
                          <button
                            onClick={() =>
                              setPickingAssetFor(
                                pickingAssetFor === job.id ? null : job.id
                              )
                            }
                            className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                          >
                            🗂 從素材庫選
                          </button>
                        </div>
                      )}
                    </div>

                    {/* ── 素材庫面板 ── */}
                    {pickingAssetFor === job.id && (
                      <div className="mb-3 rounded border border-indigo-200 bg-indigo-50/50 p-3">
                        <div className="mb-2 flex items-center justify-between text-xs">
                          <span className="font-medium text-indigo-900">
                            素材庫（{assets.length} 張已上傳的圖片）
                          </span>
                          <button
                            onClick={() => setPickingAssetFor(null)}
                            className="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-600"
                          >
                            關閉
                          </button>
                        </div>
                        {assets.length === 0 ? (
                          <p className="text-xs text-gray-500">
                            素材庫是空的 —— 先上傳圖片，或按「+ 新增配圖」上傳。
                          </p>
                        ) : (
                          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                            {assets.map((a) => {
                              // ⚠️ 2026-12-28：素材庫混有影片
                              //    → 影片用 <video> 顯示（<img src=mp4> 是空白方塊）
                              //    → 影片不能被選來當配圖（輪播只吃圖片）
                              const isVid = isVideoAsset(a);
                              return (
                              <div key={`${a.source}-${a.id}-${a.filename}`} className="group relative">
                                {isVid ? (
                                  <video
                                    src={a.url}
                                    className="h-20 w-full rounded border border-gray-200 bg-white object-cover"
                                    muted
                                    playsInline
                                    preload="metadata"
                                  />
                                ) : (
                                  <img
                                    src={a.url}
                                    alt={a.filename}
                                    className="h-20 w-full rounded border border-gray-200 bg-white object-cover"
                                  />
                                )}
                                {a.source === 'static' && (
                                  <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[8px] text-white">
                                    靜態
                                  </span>
                                )}
                                {isVid && (
                                  <span className="absolute right-1 top-1 rounded bg-purple-600 px-1 text-[8px] text-white">
                                    影片
                                  </span>
                                )}
                                <div className="mt-1 flex gap-1">
                                  {isVid ? (
                                    <button
                                      onClick={() => {
                                        // 影片不是配圖 → 只能設為「影片本身」
                                        const cur = edits[job.id];
                                        if (!cur) return;
                                        setEdits((prev) => ({
                                          ...prev,
                                          [job.id]: { ...cur, video: a.url },
                                        }));
                                        setPickingAssetFor(null);
                                      }}
                                      className="flex-1 rounded bg-purple-600 px-1 py-0.5 text-[10px] font-medium text-white hover:bg-purple-700"
                                      title="設為影片（不是配圖）"
                                    >
                                      設為影片
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => applyAsset(job.id, a.url, 'replace')}
                                        className="flex-1 rounded bg-indigo-600 px-1 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700"
                                        title="取代全部配圖"
                                      >
                                        取代
                                      </button>
                                      <button
                                        onClick={() => applyAsset(job.id, a.url, 'append')}
                                        className="flex-1 rounded border border-indigo-300 bg-white px-1 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-50"
                                        title="加到最後"
                                      >
                                        加圖
                                      </button>
                                    </>
                                  )}
                                </div>
                                <p
                                  className="mt-0.5 truncate text-[9px] text-gray-400"
                                  title={a.filename}
                                >
                                  {a.filename}
                                </p>
                              </div>
                              );
                            })}
                          </div>
                        )}
                        <p className="mt-2 text-[10px] text-gray-500">
                          選好後記得按「儲存修改」才會寫進 DB。
                        </p>
                      </div>
                    )}

                    {images.length === 0 && !qr && !e.video && (
                      <p className="rounded border border-dashed border-gray-300 p-4 text-center text-xs text-gray-500">
                        沒有配圖（純文字貼文）
                      </p>
                    )}

                    {/* ⭐ 2026-12-26：影片區塊（可替換／可刪除）*/}
                    {/*   影片獨立於配圖 —— 不進輪播、不排序， */}
                    {/*   但 Isaac 要求能換影片、刪影片。*/}
                    <div className="mb-3 rounded border border-purple-200 bg-purple-50 p-2">
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="font-medium text-purple-800">
                          影片{'(影片不當配圖，但可替換或刪除)'}
                        </span>
                        <button
                          onClick={() => pickFile(job, { kind: 'video' })}
                          disabled={uploading}
                          className="rounded border border-purple-300 bg-white px-2 py-1 text-xs font-medium text-purple-800 hover:bg-purple-100 disabled:opacity-50"
                        >
                          {e.video ? '替換影片' : '+ 上傳影片'}
                        </button>
                      </div>

                      {e.video ? (
                        <div className="flex items-center gap-3">
                          <a
                            href={e.video}
                            target="_blank"
                            rel="noreferrer"
                            className="block"
                            title={`影片：${e.video}`}
                          >
                            <video
                              src={e.video}
                              className="h-28 rounded bg-gray-200"
                              muted
                              playsInline
                              preload="metadata"
                            />
                          </a>
                          <div className="flex flex-col gap-1">
                            <button
                              onClick={() => pickFile(job, { kind: 'video' })}
                              disabled={uploading}
                              className="rounded bg-purple-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-purple-700 disabled:opacity-50"
                            >
                              替換
                            </button>
                            <button
                              onClick={() => removeVideo(job)}
                              className="rounded bg-red-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-red-700"
                            >
                              刪除
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-[11px] text-purple-700">
                          {jobVideo(job)
                            ? '這則原本有影片（已標記為待刪除，儲存後生效）'
                            : '這則草稿沒有影片'}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-3">
                      {images.map((u, i) => {
                        /* ⚠️ 影片不做圖片編輯（Isaac：如果是影片就不要用） */
                        const isVideo = isVideoUrl(u);
                        return (
                          <div
                            key={`${u}-${i}`}
                            className={
                              isVideo
                                ? 'w-40 rounded border border-gray-200 bg-gray-100 p-1.5'
                                : 'w-32 rounded border border-gray-200 bg-white p-1.5'
                            }
                          >
                            <a
                              href={u}
                              target="_blank"
                              rel="noreferrer"
                              className="group relative block"
                              title={isVideo ? `影片：${u}` : `第 ${i + 1} 張：${u}`}
                            >
                              {isVideo ? (
                                /* 影片不進配圖編輯 → 只顯示標記，不提供換圖／排序 */
                                <div className="flex h-28 w-full items-center justify-center rounded bg-gray-200 text-2xl text-gray-500">
                                  ▶
                                </div>
                              ) : (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img
                                  src={u}
                                  alt={`第 ${i + 1} 張配圖`}
                                  className="h-28 w-full rounded object-cover"
                                  onError={(ev) => {
                                    (ev.target as HTMLImageElement).style.visibility =
                                      'hidden';
                                  }}
                                />
                              )}
                              {!isVideo && (
                                <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 text-[10px] font-medium text-white">
                                  {i + 1}
                                </span>
                              )}
                              {isVideo && (
                                <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1.5 text-[10px] font-medium text-white">
                                  影片
                                </span>
                              )}
                            </a>
                            {isVideo ? (
                              <p className="mt-1 text-center text-[10px] text-gray-500">
                                影片不提供換圖
                              </p>
                            ) : (
                              <div className="mt-1 flex flex-wrap gap-1">
                                <button
                                  onClick={() =>
                                    pickFile(job, { kind: 'carousel', index: i })
                                  }
                                  disabled={uploading}
                                  className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                                  title="上傳新圖替換這張"
                                >
                                  替換
                                </button>
                                <button
                                  onClick={() => moveImage(job, i, -1)}
                                  disabled={i === 0}
                                  className="rounded border border-gray-300 px-1.5 py-0.5 text-[10px] text-gray-700 hover:bg-gray-50 disabled:opacity-30"
                                  title="往前移"
                                >
                                  ←
                                </button>
                                <button
                                  onClick={() => moveImage(job, i, 1)}
                                  disabled={i === images.length - 1}
                                  className="rounded border border-gray-300 px-1.5 py-0.5 text-[10px] text-gray-700 hover:bg-gray-50 disabled:opacity-30"
                                  title="往後移"
                                >
                                  →
                                </button>
                                <button
                                  onClick={() => removeImage(job, i)}
                                  className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-red-700"
                                  title="刪掉這張"
                                >
                                  刪除
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {/* QR Code（固定最後一張） */}
                      {qr && (
                        <div className="w-32 rounded border border-amber-300 bg-amber-50 p-1.5">
                          <a
                            href={qr}
                            target="_blank"
                            rel="noreferrer"
                            className="relative block"
                            title={`QR Code：${qr}`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={qr}
                              alt="賣場 QR Code"
                              className="h-28 w-full rounded object-cover"
                              onError={(ev) => {
                                (ev.target as HTMLImageElement).style.visibility =
                                  'hidden';
                              }}
                            />
                            <span className="absolute bottom-1 right-1 rounded bg-amber-500 px-1.5 text-[10px] font-medium text-white">
                              QR
                            </span>
                          </a>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <button
                              onClick={() => pickFile(job, { kind: 'qr' })}
                              disabled={uploading}
                              className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              替換
                            </button>
                            <button
                              onClick={() => setEdit(job.id, { qr: null })}
                              className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-red-700"
                            >
                              刪除
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {uploading && (
                      <p className="mt-2 text-xs text-blue-700">上傳中…</p>
                    )}
                  </div>

                  {job.last_error && (
                    <p className="mb-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      上次錯誤：{job.last_error}
                    </p>
                  )}

                  {/* 隱藏的檔案輸入（每張草稿一個） */}
                  <input
                    ref={(el) => {
                      fileInputs.current[job.id] = el;
                    }}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                    className="hidden"
                    onChange={(ev) => onFileChosen(job, ev)}
                  />

                  <div className="flex flex-wrap items-end gap-3 border-t border-gray-100 pt-4">
                    {/* ⭐ 2026-12-27：自回覆不排時間（由主貼發布時間 + 延遲決定） */}
                    {job.reply_to_job_id ? (
                      <p className="text-xs text-gray-500">
                        ⏱ 送出時間自動決定：主貼 #{job.reply_to_job_id}{' '}
                        發布後
                        {job.reply_after_seconds === 0
                          ? '立刻'
                          : ` ${Math.round(
                              (job.reply_after_seconds ?? 0) / 60
                            )} 分鐘`}
                      </p>
                    ) : (
                      <label className="flex flex-col text-xs text-gray-600">
                        排定發布時間
                        <input
                          type="datetime-local"
                          value={schedules[job.id] ?? ''}
                          onChange={(ev) =>
                            setSchedules((s) => ({ ...s, [job.id]: ev.target.value }))
                          }
                          className="mt-1 rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                        />
                      </label>
                    )}

                    <button
                      onClick={() => saveEdit(job)}
                      disabled={busy || uploading || !dirty}
                      className={
                        dirty
                          ? 'rounded-md bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50'
                          : 'rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-400 disabled:opacity-50'
                      }
                    >
                      {busy ? '儲存中…' : '儲存修改'}
                    </button>

                    {/* ⭐ 2026-12-26：已核准的貼文不能重新核准 */}
                    {job.status === 'approved' ? (
                      <span
                        className="rounded-md border border-green-200 bg-green-50 px-4 py-2 text-sm font-medium text-green-700"
                        title="已核准，發布前仍可改時間（見行事曆）"
                      >
                        ✓ 已核准
                      </span>
                    ) : (
                      <button
                        onClick={() => approve(job)}
                        disabled={busy || over}
                        className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
                        title={
                          over ? '文字超過平台上限，請先縮短' : '核准並排程發布'
                        }
                      >
                        {busy ? '處理中…' : '核准'}
                      </button>
                    )}

                    <button
                      onClick={() => reject(job)}
                      disabled={busy}
                      className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      退回
                    </button>

                    {/* ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
                     *
                     * → 每張卡片都能個別刪（draft / rejected / needs_review / approved）
                     * → 已核准的也可刪（= 取消排程 + 軟關閉，行事曆上會消失）
                     * → publishing / published 不讓刪（正在送／已發出的歷史）
                     * → 後端只 UPDATE（status → 'deleted'），資料保留
                     */}
                    {job.status === 'published' ||
                    job.status === 'publishing' ? (
                      <span
                        className="rounded-md border border-gray-200 bg-gray-50 px-4 py-2 text-sm font-medium text-gray-400"
                        title="發布中／已發布的貼文不可刪除 —— 那是已送出去的歷史"
                      >
                        不可刪除
                      </span>
                    ) : (
                      <button
                        onClick={() => removeDraft(job)}
                        disabled={busy}
                        className="rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        title="從佇列移除（資料仍保留在 DB）"
                      >
                        刪除
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}
