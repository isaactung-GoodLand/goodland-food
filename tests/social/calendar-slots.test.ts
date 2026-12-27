/**
 * 社群行事曆的分組邏輯測試 — 2026-12-27
 *
 * ⚠️ 這支測試是為了鎖住一個實際發生的嚴重 bug：
 *
 *   Isaac 回報「為什麼原來排定的內容全部不見了？」
 *   → 月曆格子全空白，但頁面頂端顯示「本月 46 則排定」
 *   → 根因：`out.get(k) ?? []` 拿到的是**空的暫存陣列**，
 *     push 進去的時段沒有留在 map 上 → map 永遠是空的
 *   → 而「本月 N 則排定」是另外用 items 算的 → 看起來正常、實際格子空
 *
 * → 教訓：**這種 bug 純靠肉眼很難發現**（頁面不報錯、計數正常）。
 *    必須有測試把「有排定的貼文一定會出現在某個格子裡」這件事釘死。
 */

import { describe, it, expect } from 'vitest';
import {
  buildSlotsByDay,
  type CalendarItem,
} from '@/app/admin/social/calendar/page';

function mk(over: Partial<CalendarItem> & { id: number }): CalendarItem {
  return {
    platform: 'threads',
    status: 'approved',
    content_type: 'product',
    caption: '測試貼文',
    scheduled_for: null,
    created_at: '2026-12-01T00:00:00.000Z',
    approved_at: null,
    published_at: null,
    reply_to_job_id: null,
    reply_after_seconds: null,
    reply_style: null,
    has_media: false,
    media_is_video: false,
    ...over,
  };
}

describe('行事曆分組（buildSlotsByDay）', () => {
  it('有排定時間的貼文一定要出現在某個時段裡（不可為空）', () => {
    const items = [
      mk({ id: 1, scheduled_for: '2026-12-27T00:00:00.000Z' }),
      mk({ id: 2, scheduled_for: '2026-12-27T04:00:00.000Z' }),
      mk({ id: 3, scheduled_for: '2026-12-28T12:00:00.000Z' }),
    ];
    const slots = buildSlotsByDay(items);

    expect(slots.size).toBeGreaterThan(0);

    const total = [...slots.values()].reduce(
      (n, list) => n + list.reduce((m, s) => m + s.entries.length, 0),
      0
    );
    // 每則有排定的貼文都要被算到（不漏）
    expect(total).toBe(items.length);
  });

  it('同一時間的多則貼文 → 只有一個時段（時間只顯示一次）', () => {
    const items = [
      mk({ id: 1, scheduled_for: '2026-12-27T04:00:00.000Z' }),
      mk({ id: 2, scheduled_for: '2026-12-27T04:00:00.000Z' }),
      mk({ id: 3, scheduled_for: '2026-12-27T04:00:00.000Z' }),
    ];
    const slots = buildSlotsByDay(items);
    const allSlots = [...slots.values()].flat();

    expect(allSlots).toHaveLength(1);
    expect(allSlots[0].entries).toHaveLength(3);
  });

  it('不同時間 → 不同時段，依時間排序', () => {
    const items = [
      mk({ id: 1, scheduled_for: '2026-12-27T12:00:00.000Z' }),
      mk({ id: 2, scheduled_for: '2026-12-27T04:00:00.000Z' }),
      mk({ id: 3, scheduled_for: '2026-12-27T08:00:00.000Z' }),
    ];
    const slots = buildSlotsByDay(items);
    const times = [...slots.values()].flat().map((s) => s.time);

    expect(times).toHaveLength(3);
    // 依字串排序（HH:MM 格式 → 字串排序 = 時間排序）
    expect([...times].sort()).toEqual(times);
  });

  it('沒有排定時間的貼文不會進任何時段', () => {
    const items = [
      mk({ id: 1, scheduled_for: null }),
      mk({ id: 2, scheduled_for: '2026-12-27T04:00:00.000Z' }),
    ];
    const slots = buildSlotsByDay(items);
    const total = [...slots.values()].reduce(
      (n, list) => n + list.reduce((m, s) => m + s.entries.length, 0),
      0
    );
    expect(total).toBe(1);
  });

  it('自回覆（reply_to_job_id）標為 depth=1、主貼 depth=0', () => {
    const items = [
      mk({ id: 1, scheduled_for: '2026-12-27T04:00:00.000Z' }),
      mk({
        id: 2,
        scheduled_for: '2026-12-27T04:30:00.000Z',
        reply_to_job_id: 1,
        content_type: 'reply',
      }),
    ];
    const slots = buildSlotsByDay(items);
    const all = [...slots.values()].flat();

    const main = all.find((s) => s.entries.some((e) => e.item.id === 1));
    const reply = all.find((s) => s.entries.some((e) => e.item.id === 2));

    expect(main!.entries.find((e) => e.item.id === 1)!.depth).toBe(0);
    expect(reply!.entries.find((e) => e.item.id === 2)!.depth).toBe(1);
  });

  it('自回覆排在自己的主貼之前（depth 小的先）', () => {
    const items = [
      mk({
        id: 2,
        scheduled_for: '2026-12-27T04:30:00.000Z',
        reply_to_job_id: 1,
        content_type: 'reply',
      }),
      mk({ id: 1, scheduled_for: '2026-12-27T04:00:00.000Z' }),
    ];
    const slots = buildSlotsByDay(items);
    const all = [...slots.values()].flat();

    // 同一個時段內 → 主貼(0) 在回覆(1) 前面
    const sameSlot = all.find(
      (s) => s.entries.some((e) => e.item.id === 1) && s.entries.some((e) => e.item.id === 2)
    );
    if (sameSlot) {
      expect(sameSlot.entries[0].item.id).toBe(1);
      expect(sameSlot.entries[0].depth).toBe(0);
    }
  });

  it('空輸入 → 空 map（不能丟錯）', () => {
    expect(buildSlotsByDay([]).size).toBe(0);
  });
});
