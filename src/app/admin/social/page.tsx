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
 */
function charLen(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * 取這筆草稿實際會發的圖片清單。
 *
 * ⚠️ 規則必須與後端 queue.ts 的 buildMediaUrls() 一致：
 *    media_urls 照順序 → 再 append qr_code_url → 去重。
 */
function effectiveImages(job: DraftJob): string[] {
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
 */
function isVideoUrl(url: string): boolean {
  return /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url);
}

/** 從實際圖片清單拆出「輪播圖」與「QR」（QR 永遠是最後一張）。 */
function splitImages(job: DraftJob): { images: string[]; qr: string | null } {
  const all = effectiveImages(job);
  if (job.qr_code_url && all[all.length - 1] === job.qr_code_url) {
    return { images: all.slice(0, -1), qr: job.qr_code_url };
  }
  return { images: all, qr: job.qr_code_url };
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
          video: j.media_url && isVideoUrl(j.media_url) ? j.media_url : null,
        };
      }
      setEdits(nextEdits);
    } catch (e: any) {
      setError(e.message || '載入失敗');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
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
  }, [jobs, filter]);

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

    for (const j of filtered) {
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
  }, [filtered]);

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
      const serverVideo =
        job.media_url && isVideoUrl(job.media_url) ? job.media_url : null;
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
            : job.media_url && isVideoUrl(job.media_url)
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
                        <button
                          onClick={() => pickFile(job, { kind: 'carousel', index: -1 })}
                          disabled={uploading}
                          className="rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          + 新增配圖
                        </button>
                      )}
                    </div>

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
                          {job.media_url && isVideoUrl(job.media_url)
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
