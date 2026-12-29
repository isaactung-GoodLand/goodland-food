'use client';

/**
 * 社群貼文行事曆
 *
 * 路由：/admin/social/calendar
 *
 * ⭐ 2026-12-26：Isaac 要求
 *   - 「建立一個行事曆，把所有排定發送的文章都按照時程排在上面」
 *   - 「還要可以調整送出時間」
 *
 * 功能：
 *   - 月視圖：每天一個格子，格子裡列出當天排定的貼文
 *   - 上一個月 / 下一個月 / 回到本月
 *   - 點貼文 → 可以直接改送出時間（datetime-local）
 *   - 改完立即寫進 DB（POST /admin/api/social/schedule）
 *
 * ⚠️ 只顯示「有排定時間」的貼文。沒有時間的（draft 未排程）不在行事曆上，
 *    但會列在下方「未排程」清單 → 提醒 Isaac 還沒排。
 *
 * ⭐ 2026-12-28 Isaac：「排程中只顯示核準的內容, 未核準的不要顯示」
 *   → 行事曆只顯示**已核准**的（approved / publishing / published）
 *   → 未核准的（draft / rejected / needs_review）完全不出現。
 *   → 實測原本會混著 37 筆 draft + 19 筆 rejected + 2 筆 needs_review
 *     在排程表上 → Isaac 誤以為「排程滿了」，實際上那些都還沒核准。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
// ⭐ 2026-12-28：「已核准」狀態的單一事實來源（server + client 共用）
import { APPROVED_STATUSES } from '@/lib/social/approved-status';
// ⭐ 2026-12-29：排定時間的合理性檢查（單一事實來源，server + client 共用）
import {
  looksLikeValidScheduleInput,
  validateScheduledFor,
} from '@/lib/social/schedule-guard';

export interface CalendarItem {
  id: number;
  platform: string;
  status: string;
  content_type: string;
  caption: string;
  scheduled_for: string | null;
  created_at: string;
  approved_at: string | null;
  published_at: string | null;
  reply_to_job_id: number | null;
  reply_after_seconds: number | null;
  reply_style: string | null;
  has_media: boolean;
  media_is_video: boolean;
}

const PLATFORM_LABEL: Record<string, string> = {
  threads: 'Threads',
  facebook: 'Facebook',
  instagram: 'Instagram',
};

const STATUS_STYLE: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-700 border-gray-200',
  rejected: 'bg-red-50 text-red-700 border-red-200',
  approved: 'bg-green-50 text-green-700 border-green-200',
  publishing: 'bg-blue-50 text-blue-700 border-blue-200',
  published: 'bg-purple-50 text-purple-700 border-purple-200',
  needs_review: 'bg-amber-50 text-amber-800 border-amber-200',
  // ⭐ 2026-12-28：軟關閉（已刪，資料保留）
  deleted: 'bg-gray-100 text-gray-400 border-gray-200 line-through',
};

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  rejected: '已退回',
  approved: '已核准',
  publishing: '發送中',
  published: '已發布',
  needs_review: '待處理',
  deleted: '已刪除',
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 把 Date 轉成 datetime-local 需要的格式（本地時區） */
function toLocalInput(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 行事曆格子的日期 key（本地時區 YYYY-MM-DD） */
function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 貼文的第一行（當標題用） */
function firstLine(caption: string, max = 24): string {
  const line = caption.split('\n').find((l) => l.trim()) ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export interface CalendarSlotEntry {
  item: CalendarItem;
  /** 層級：0 = 主貼、1 = 自回覆 */
  depth: 0 | 1;
}

export interface CalendarSlot {
  /** 這個時段唯一的時間字串 */
  time: string;
  /** 該時段的內容（主貼 + 它們的自回覆） */
  entries: CalendarSlotEntry[];
}

/**
 * ⭐ 2026-12-27：為自回覆**推算**它的實際時間。
 *
 * 背景
 * ----
 * 自回覆的 `scheduled_for` 刻意是 NULL —— 因為它的時間不是「核准時排定的」，
 * 而是「主貼**實際發布**之後 + 延遲」：
 *   - 第一則：主貼發布後立刻（延遲 0 秒）
 *   - 第二則：主貼發布後 15 分鐘（延遲 900 秒）
 *
 * → 所以行事曆要用主貼的時間（排定時間，未發布時；已發布時用 published_at）
 *   加上延遲 → 推出回覆的時間，回覆才會出現在月曆上。
 *
 * ⚠️ 主貼還沒發布、也還沒排定 → 推不出來 → 回覆留在「尚未排定」以外
 *    （既有的 unscheduled 篩選本來就排除 reply_to_job_id → 不會出現在未排程清單）。
 */
export function resolveReplyTimes(
  items: CalendarItem[]
): CalendarItem[] {
  const byId = new Map<number, CalendarItem>();
  for (const it of items) byId.set(it.id, it);

  const out: CalendarItem[] = [];

  for (const it of items) {
    if (!it.reply_to_job_id) {
      out.push(it);
      continue;
    }

    const parent = byId.get(it.reply_to_job_id);
    // 找不到主貼（被刪／被軟關閉）→ 維持原樣（沒有時間）
    if (!parent) {
      out.push(it);
      continue;
    }

    // 主貼的基準時間：已發布用 published_at（真實發布時間），否則用排定時間
    const base = parent.published_at ?? parent.scheduled_for;
    if (!base) {
      out.push(it);
      continue;
    }

    const delayMs = (it.reply_after_seconds ?? 0) * 1000;
    const when = new Date(new Date(base).getTime() + delayMs);

    out.push({
      ...it,
      // 推算出的時間（回覆本身的 scheduled_for 維持 NULL）
      scheduled_for: when.toISOString(),
    });
  }

  return out;
}

/**
 * ⭐ 2026-12-27：依「日期 → 時段」分組（抽出成純函式以便測試）。
 *
 * ⚠️ 這裡踩過一個嚴重的坑：原本寫成
 *      `const daySlots = out.get(k) ?? []`
 *    → 拿到的是**空的暫存陣列**，push 進去的東西沒有留在 map 上
 *    → map 永遠是空的 → 月曆格子全部空白
 *    （但「本月 N 則排定」的計數是另外用 items 算的 → 看起來像有資料，實際格子是空的）
 *
 * → 必須拿到 map 裡**同一個**陣列參考（沒有才建立並 set 回去）。
 */
export function buildSlotsByDay(items: CalendarItem[]): Map<string, CalendarSlot[]> {
  const out = new Map<string, CalendarSlot[]>();

  // 先找出每筆回覆的主貼
  const parentOf = new Map<number, CalendarItem>();
  for (const it of items) {
    if (it.reply_to_job_id) {
      const p = items.find((x) => x.id === it.reply_to_job_id);
      if (p) parentOf.set(it.id, p);
    }
  }

  for (const it of items) {
    if (!it.scheduled_for) continue;
    const k = dayKey(new Date(it.scheduled_for));
    const timeKey = fmtTime(it.scheduled_for);
    const depth: 0 | 1 = it.reply_to_job_id ? 1 : 0;

    // ⚠️ 拿到 map 裡同一個陣列參考（沒有才建立）→ push 才會留在 map 上
    let daySlots = out.get(k);
    if (!daySlots) {
      daySlots = [];
      out.set(k, daySlots);
    }
    let slot = daySlots.find((s) => s.time === timeKey);
    if (!slot) {
      slot = { time: timeKey, entries: [] };
      daySlots.push(slot);
    }
    slot.entries.push({ item: it, depth });
  }

  // 每個時段內：主貼在前，自回覆依 id 排；時段依時間排
  for (const daySlots of out.values()) {
    for (const slot of daySlots) {
      slot.entries.sort(
        (a, b) => a.depth - b.depth || a.item.id - b.item.id
      );
    }
    daySlots.sort(
      (a, b) =>
        a.time.localeCompare(b.time) ||
        (a.entries[0]?.item.id ?? 0) - (b.entries[0]?.item.id ?? 0)
    );
  }

  return out;
}

export default function SocialCalendarPage() {
  /** 行事曆目前顯示的月份（該月 1 號） */
  const [month, setMonth] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  /** 正在改時間的貼文 id */
  const [editing, setEditing] = useState<number | null>(null);
  /** 改時間的輸入值 */
  const [editValue, setEditValue] = useState<string>('');
  // 🔴 2026-12-29：改時間的即時合理性檢查
  //   實測事故：Chrome 的 datetime-local 分段輸入框把整串吃進年份段
  //   → 值變成 0711-02-02 → 存進 DB 變成 2028-02-01（兩年後）
  const editGuard = useMemo(() => {
    if (!editValue) return { ok: false, reason: '' };
    if (!looksLikeValidScheduleInput(editValue).ok) {
      return {
        ok: false,
        reason:
          '時間格式不正確 —— 請在「年」「月」「日」「時」「分」各欄分別輸入（不要一次打整串）',
      };
    }
    const g = validateScheduledFor(new Date(editValue));
    return { ok: g.ok, reason: g.reason ?? '' };
  }, [editValue]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch('/admin/api/social/calendar');
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '載入失敗');
      setItems(data.items || []);
    } catch (e: any) {
      setError(e.message || '載入失敗');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * 依日期分組
   *
   * ⭐ 2026-12-27：自回覆的時間由「主貼 published_at + 延遲」決定，
   *    而 published_at 只有已發布的主貼才有 → 用主貼的排定時間 + 延遲推算，
   *    讓回覆在行事曆上落在正確的位置（不會全部掉到「未排程」）。
   */
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarItem[]>();
    for (const it of items) {
      if (!it.scheduled_for) continue;
      const k = dayKey(new Date(it.scheduled_for));
      const list = map.get(k) ?? [];
      list.push(it);
      map.set(k, list);
    }
    return map;
  }, [items]);

  /**
   * ⭐ 2026-12-27：把回覆接回它的主貼底下 + 依時段分組。
   *
   * 原本：主貼與回覆各自帶 scheduled_for（或回覆是 NULL）→ 同一個時段
   *      會出現好幾條重複的時間標籤，看起來雜亂。
   *
   * → 改成：**一個時段只顯示一次時間**，該時段底下的貼文（含自回覆）一起列。
   *
   * ⚠️ 邏輯在 buildSlotsByDay()（純函式，可測）→ 別在這裡重寫一份。
   */
  const slotsByDay = useMemo(
    () => buildSlotsByDay(resolveReplyTimes(items)),
    [items]
  );

  /** 這個月的格子（含前後補滿 6 週） */
  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    const out: { key: string; day: number; inMonth: boolean; today: boolean }[] = [];
    const todayKey = dayKey(new Date());
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      out.push({
        key: dayKey(d),
        day: d.getDate(),
        inMonth: d.getMonth() === month.getMonth(),
        today: dayKey(d) === todayKey,
      });
    }
    return out;
  }, [month]);

  /**
   * 沒有排定時間的貼文。
   *
   * ⭐ 2026-12-27：**排除自回覆**。
   *    自回覆的時間由主貼決定（沒有自己的 scheduled_for），
   *    把它列進「尚未排定」會讓清單看起來有几十則待處理 → 其實不需要管。
   *
   * ⭐ 2026-12-28 Isaac：「排程中只顯示核準的內容, 未核準的不要顯示」
   *    → API 已經只回已核准的（approved / publishing / published）
   *    → 這裡再濾一次是為了**保險**（前端不該假設後端篩過了）
   *    → 未核准的（draft / rejected / needs_review）一律不顯示。
   */
  const unscheduled = useMemo(
    () =>
      items.filter(
        (it) =>
          !it.scheduled_for &&
          it.status !== 'published' &&
          !it.reply_to_job_id &&
          APPROVED_STATUSES.includes(it.status as never)
      ),
    [items]
  );

  const startEdit = (it: CalendarItem) => {
    setEditing(it.id);
    setEditValue(toLocalInput(it.scheduled_for));
  };

  const saveTime = async (it: CalendarItem) => {
    setBusyId(it.id);
    setError(null);
    try {
      const r = await fetch('/admin/api/social/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: it.id, scheduled_for: new Date(editValue).toISOString() }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '改時間失敗');
      setEditing(null);
      await load();
    } catch (e: any) {
      setError(e.message || '改時間失敗');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
   *
   * 行事曆上每一則貼文都要能個別刪。
   *
   * ⚠️ 只能刪「未核准的」：
   *   - draft / rejected / needs_review → 可刪
   *   - approved / publishing / published → 不可刪
   *     （approved 可能已被 dispatcher 取走 → 刪了會讓「核准時看到的」
   *      與「實際發出去的」對不上）
   *
   * ⚠️ 後端只 UPDATE（status → 'deleted'），資料保留（甘田紅線）。
   */
  const removeItem = async (it: CalendarItem) => {
    if (
      !confirm(
        `刪除貼文 #${it.id}？\n\n${firstLine(it.caption, 50)}\n\n` +
          `⚠️ 這只是把它從佇列移除（資料仍保留在 DB）。\n` +
          `若已核准 → 同時取消它的排程。\n` +
          `發布中／已發布的貼文不能刪。`
      )
    ) {
      return;
    }
    setBusyId(it.id);
    setError(null);
    try {
      const r = await fetch(`/api/social/publish/${it.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '行事曆手動刪除' }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '刪除失敗');
      await load();
    } catch (e: any) {
      setError(e.message || '刪除失敗');
    } finally {
      setBusyId(null);
    }
  };

  const prevMonth = () =>
    setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1));
  const nextMonth = () =>
    setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1));
  const thisMonth = () => {
    const now = new Date();
    setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
  };

  const monthLabel = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`;
  const monthCount = useMemo(
    () =>
      resolveReplyTimes(items).filter(
        (it) =>
          it.scheduled_for &&
          new Date(it.scheduled_for).getMonth() === month.getMonth() &&
          new Date(it.scheduled_for).getFullYear() === month.getFullYear()
      ).length,
    [items, month]
  );

  /**
   * ⭐ 2026-12-27：本月的時段清單（每個時段一列，底下帶該時段的所有貼文）。
   *
   * → 表格只顯示「本月」的 → 從 slotsByDay 篩出本月那些天。
   */
  const monthSlots = useMemo(() => {
    const out: CalendarSlot[] = [];
    for (const daySlots of slotsByDay.values()) {
      for (const slot of daySlots) {
        const first = slot.entries[0]?.item;
        if (!first?.scheduled_for) continue;
        const d = new Date(first.scheduled_for);
        if (
          d.getMonth() === month.getMonth() &&
          d.getFullYear() === month.getFullYear()
        ) {
          out.push(slot);
        }
      }
    }
    out.sort(
      (a, b) =>
        a.time.localeCompare(b.time) ||
        (a.entries[0]?.item.id ?? 0) - (b.entries[0]?.item.id ?? 0)
    );
    return out;
  }, [slotsByDay, month]);

  return (
    <div className="mx-auto max-w-6xl p-4">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">社群貼文行事曆</h1>
          <p className="text-xs text-gray-500">
            {monthLabel} · 本月 {monthCount} 則排定
            {unscheduled.length > 0 && ` · ⚠️ ${unscheduled.length} 則尚未排時間`}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={prevMonth}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-sm hover:bg-gray-50"
          >
            ← 上月
          </button>
          <button
            onClick={thisMonth}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-sm hover:bg-gray-50"
          >
            本月
          </button>
          <button
            onClick={nextMonth}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-sm hover:bg-gray-50"
          >
            下月 →
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-3 rounded border border-red-300 bg-red-50 p-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-sm text-gray-500">載入中…</p>
      ) : (
        <>
          {/* 星期列 */}
          <div className="mb-1 grid grid-cols-7 gap-1 text-center text-xs font-medium text-gray-500">
            {WEEKDAYS.map((w) => (
              <div key={w}>週{w}</div>
            ))}
          </div>

          {/* 月曆格 */}
          <div className="grid grid-cols-7 gap-1">
            {cells.map((c) => {
              const daySlots = slotsByDay.get(c.key) ?? [];
              return (
                <div
                  key={c.key}
                  className={`min-h-[104px] rounded border p-1 ${
                    c.inMonth ? 'border-gray-200 bg-white' : 'border-gray-100 bg-gray-50'
                  } ${c.today ? 'ring-2 ring-blue-300' : ''}`}
                >
                  <div
                    className={`mb-1 text-right text-[11px] ${
                      c.today ? 'font-bold text-blue-600' : c.inMonth ? 'text-gray-600' : 'text-gray-300'
                    }`}
                  >
                    {c.day}
                  </div>
                  <div className="space-y-1">
                    {/* ⭐ 2026-12-27：一個時段只顯示一次時間，其下列出該時段所有貼文 */}
                    {daySlots.map((slot) => (
                      <div key={slot.time} className="space-y-0.5">
                        <div className="text-[9px] font-mono text-gray-400">
                          {slot.time}
                        </div>
                        {slot.entries.map(({ item: it, depth }) => (
                          <div
                            key={it.id}
                            className={`group relative rounded border px-1 py-0.5 text-[10px] leading-tight ${
                              depth === 1
                                ? 'ml-2 border-l-2 border-l-purple-300 border-gray-100 bg-purple-50/50 text-purple-900'
                                : STATUS_STYLE[it.status] ??
                                  'border-gray-200 bg-gray-50 text-gray-600'
                            }`}
                            title={`#${it.id} ${PLATFORM_LABEL[it.platform] ?? it.platform} · ${
                              STATUS_LABEL[it.status] ?? it.status
                            }${
                              it.content_type === 'culture'
                                ? ' · 文化篇'
                                : it.content_type === 'reply'
                                  ? ' · 自回覆'
                                  : ' · 產品篇'
                            }`}
                          >
                            <div className="flex items-center gap-1">
                              {depth === 1 && (
                                <span className="text-[9px]">↩</span>
                              )}
                              <span className="truncate">
                                {firstLine(it.caption, 12)}
                              </span>
                            </div>
                            {/* ⭐ 2026-12-28 Isaac：「不核準的貼文也不能刪除, 請修改為可個別刪除」
                             * → 每一則都能個別刪（滑鼠移上去才顯示，避免畫面太擠）
                             * → 已發布的不讓刪（那是歷史）*/}
                            {it.status !== 'published' &&
                              it.status !== 'publishing' && (
                                <button
                                  onClick={() => removeItem(it)}
                                  disabled={busyId === it.id}
                                  title={`刪除 #${it.id}（資料仍保留在 DB）`}
                                  className="absolute -right-1 -top-1 hidden h-4 w-4 items-center justify-center rounded-full border border-red-300 bg-white text-[9px] font-bold text-red-600 hover:bg-red-50 group-hover:flex disabled:opacity-50"
                                >
                                  ✕
                                </button>
                              )}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 未排程清單 */}
          {unscheduled.length > 0 && (
            <div className="mt-5 rounded border border-amber-200 bg-amber-50 p-3">
              <h2 className="mb-2 text-sm font-medium text-amber-900">
                ⚠️ 尚未排定時間（{unscheduled.length} 筆）— 請在審核台排程
              </h2>
              <div className="space-y-1">
                {unscheduled.map((it) => (
                  <div
                    key={it.id}
                    className="flex items-center justify-between rounded bg-white px-2 py-1 text-xs"
                  >
                    <span>
                      <span className="font-mono text-gray-500">#{it.id}</span>{' '}
                      {PLATFORM_LABEL[it.platform] ?? it.platform} ·{' '}
                      {firstLine(it.caption, 40)}
                    </span>
                    <a
                      href="/admin/social"
                      className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
                    >
                      去排程
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 改時間面板 */}
          {editing !== null && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
              <div className="w-[380px] rounded-lg bg-white p-4 shadow-lg">
                <h2 className="mb-3 text-sm font-bold">
                  調整送出時間 #{editing}
                </h2>
                <label className="mb-1 block text-xs text-gray-600">
                  新的送出時間（本地時區）
                </label>
                <input
                  type="datetime-local"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
                />
                {/* 🔴 2026-12-29：即時擋掉「打字打壞」的時間
                 *
                 * 實測事故：Chrome 的 datetime-local 分段輸入框，
                 * 把「2027/1/1 08:30」整串吃進年份段 → 值變成 0711-02-02
                 * → 存進 DB 變成 2028-02-01（兩年後）→ 貼文永遠不會發
                 * → 後端也有一道硬閘門（validateScheduledFor），這裡是提示 */}
                {editGuard.reason && (
                  <p className="mt-1 text-[11px] text-red-600">
                    ⚠️ {editGuard.reason}
                  </p>
                )}
                <p className="mt-2 text-[11px] text-gray-500">
                  ⚠️ 時間不得早於當下、也不得晚於 1 年後（後端會擋）。
                  改時間不需要重新核准。
                </p>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    onClick={() => setEditing(null)}
                    className="rounded border border-gray-300 px-3 py-1 text-sm hover:bg-gray-50"
                  >
                    取消
                  </button>
                  <button
                    onClick={() => {
                      const it = items.find((x) => x.id === editing);
                      if (it) saveTime(it);
                    }}
                    disabled={busyId !== null || !editGuard.ok}
                    className="rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {busyId !== null ? '儲存中…' : '儲存'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 詳細清單（可點來改時間） */}
          <div className="mt-5">
            <h2 className="mb-2 text-sm font-bold">本月排定明細</h2>
            <div className="overflow-x-auto rounded border border-gray-200">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    <th className="px-2 py-1.5">時間</th>
                    <th className="px-2 py-1.5">#</th>
                    <th className="px-2 py-1.5">平台</th>
                    <th className="px-2 py-1.5">狀態</th>
                    <th className="px-2 py-1.5">內容</th>
                    <th className="px-2 py-1.5">媒體</th>
                    <th className="px-2 py-1.5">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {/* ⭐ 2026-12-27：同一時段只顯示一次時間；自回覆縮排在主貼下 */}
                  {monthSlots.map((slot) =>
                    slot.entries.map(({ item: it, depth }, idx) => (
                      <tr
                        key={it.id}
                        className={`border-t border-gray-100 ${
                          depth === 1 ? 'bg-purple-50/40' : ''
                        }`}
                      >
                        <td className="whitespace-nowrap px-2 py-1.5 font-mono">
                          {/* 只在該時段的第一列顯示時間 */}
                          {idx === 0 ? (
                            <span className="font-medium">{slot.time}</span>
                          ) : (
                            <span className="text-gray-300">〃</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-gray-500">
                          {depth === 1 ? '↩ ' : ''}
                          {it.id}
                        </td>
                        <td className="px-2 py-1.5">
                          {PLATFORM_LABEL[it.platform] ?? it.platform}
                        </td>
                        <td className="px-2 py-1.5">
                          <span
                            className={`rounded border px-1 ${
                              STATUS_STYLE[it.status] ?? ''
                            }`}
                          >
                            {STATUS_LABEL[it.status] ?? it.status}
                          </span>
                        </td>
                        <td className="max-w-[280px] truncate px-2 py-1.5">
                          {it.content_type === 'reply' ? (
                            <span className="mr-1 rounded bg-purple-100 px-1 text-[10px] font-medium text-purple-800">
                              自回覆
                            </span>
                          ) : null}
                          {firstLine(it.caption, 40)}
                        </td>
                        <td className="px-2 py-1.5">
                          {it.media_is_video
                            ? '影片'
                            : it.has_media
                              ? '圖片'
                              : '純文字'}
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1">
                            {depth === 1 ? (
                              /* ⭐ 自回覆的時間由主貼決定 → 不能改 */
                              <span
                                className="text-[10px] text-gray-400"
                                title="自回覆時間由主貼發布時間決定"
                              >
                                隨主貼
                              </span>
                            ) : (
                              <button
                                onClick={() => startEdit(it)}
                                className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
                              >
                                改時間
                              </button>
                            )}
                            {/* ⭐ 2026-12-28：可個別刪除（已發布的不讓刪）*/}
                            {it.status !== 'published' &&
                              it.status !== 'publishing' && (
                                <button
                                  onClick={() => removeItem(it)}
                                  disabled={busyId === it.id}
                                  title={`刪除 #${it.id}（資料仍保留在 DB）`}
                                  className="rounded border border-red-300 px-2 py-0.5 text-red-600 hover:bg-red-50 disabled:opacity-50"
                                >
                                  刪除
                                </button>
                              )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {items.filter((it) => it.scheduled_for).length === 0 && (
              <p className="py-4 text-center text-xs text-gray-500">
                還沒有任何排定的貼文
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
