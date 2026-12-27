/**
 * 行事曆：自回覆時間推算 — 2026-12-27
 *
 * 背景
 * ----
 * 自回覆的 `scheduled_for` 刻意是 NULL（時間由主貼發布時間 + 延遲決定）
 * → 但行事曆要顯示回覆 → 需要推算。
 *
 * Isaac 的回覆規則（2026-12-27）：
 *   - 主貼發布後立刻 → 第一則（延遲 0 秒）
 *   - 主貼發布後 15 分鐘 → 第二則（延遲 900 秒）
 */

import { describe, it, expect } from 'vitest';
import {
  buildSlotsByDay,
  resolveReplyTimes,
  type CalendarItem,
} from '@/app/admin/social/calendar/page';

function item(over: Partial<CalendarItem>): CalendarItem {
  return {
    id: 1,
    platform: 'threads',
    status: 'approved',
    content_type: 'culture',
    caption: '測試',
    scheduled_for: null,
    created_at: '2026-12-01T00:00:00.000Z',
    approved_at: null,
    published_at: null,
    reply_to_job_id: null,
    reply_after_seconds: null,
    reply_style: null,
    has_media: true,
    media_is_video: false,
    ...over,
  };
}

describe('自回覆時間推算', () => {
  it('主貼已排定 → 回覆 = 主貼時間 + 延遲', () => {
    const main = item({
      id: 100,
      scheduled_for: '2026-12-28T04:00:00.000Z',
    });
    const reply = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 900,
    });

    const out = resolveReplyTimes([main, reply]);
    const r = out.find((x) => x.id === 101)!;
    expect(r.scheduled_for).toBe('2026-12-28T04:15:00.000Z');
  });

  it('延遲 0 秒 → 回覆跟主貼同一時間', () => {
    const main = item({
      id: 100,
      scheduled_for: '2026-12-28T04:00:00.000Z',
    });
    const reply = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 0,
    });

    const out = resolveReplyTimes([main, reply]);
    const r = out.find((x) => x.id === 101)!;
    expect(r.scheduled_for).toBe('2026-12-28T04:00:00.000Z');
  });

  it('主貼已發布 → 用 published_at（真實發布時間）當基準', () => {
    const main = item({
      id: 100,
      // 排定 04:00，但實際 04:03 才發出去
      scheduled_for: '2026-12-28T04:00:00.000Z',
      published_at: '2026-12-28T04:03:00.000Z',
    });
    const reply = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 900,
    });

    const out = resolveReplyTimes([main, reply]);
    const r = out.find((x) => x.id === 101)!;
    // → 04:03 + 15 分鐘 = 04:18（不是 04:15）
    expect(r.scheduled_for).toBe('2026-12-28T04:18:00.000Z');
  });

  it('主貼沒有時間也沒發布 → 回覆推不出來（維持沒有時間）', () => {
    const main = item({ id: 100 });
    const reply = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 900,
    });

    const out = resolveReplyTimes([main, reply]);
    expect(out.find((x) => x.id === 101)!.scheduled_for).toBeNull();
  });

  it('找不到主貼 → 回覆維持原樣', () => {
    const reply = item({
      id: 101,
      reply_to_job_id: 999,
      reply_after_seconds: 900,
    });

    const out = resolveReplyTimes([reply]);
    expect(out[0].scheduled_for).toBeNull();
  });

  it('主貼自己的時間不被改動', () => {
    const main = item({
      id: 100,
      scheduled_for: '2026-12-28T04:00:00.000Z',
    });
    const out = resolveReplyTimes([main]);
    expect(out[0].scheduled_for).toBe('2026-12-28T04:00:00.000Z');
  });

  it('兩則回覆 → 立刻(0 秒) 與 15 分鐘(900 秒) 各有時間', () => {
    const main = item({
      id: 100,
      scheduled_for: '2026-12-28T04:00:00.000Z',
    });
    const r1 = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 0,
    });
    const r2 = item({
      id: 102,
      reply_to_job_id: 100,
      reply_after_seconds: 900,
    });

    const out = resolveReplyTimes([main, r1, r2]);
    expect(out.find((x) => x.id === 101)!.scheduled_for).toBe(
      '2026-12-28T04:00:00.000Z'
    );
    expect(out.find((x) => x.id === 102)!.scheduled_for).toBe(
      '2026-12-28T04:15:00.000Z'
    );
  });

  it('推算後的回覆會出現在行事曆的時段裡', () => {
    const main = item({
      id: 100,
      scheduled_for: '2026-12-28T04:00:00.000Z',
    });
    const reply = item({
      id: 101,
      reply_to_job_id: 100,
      reply_after_seconds: 900,
    });

    const slots = buildSlotsByDay(resolveReplyTimes([main, reply]));
    const total = Array.from(slots.values()).reduce(
      (n, d) => n + d.reduce((m, s) => m + s.entries.length, 0),
      0
    );
    // 主貼 + 回覆 = 2 則都要出現
    expect(total).toBe(2);

    // 回覆在主貼之後 15 分鐘的那個時段
    // ⚠️ 不要寫死時鐘時間 → 顯示時區是 Asia/Taipei，UTC 04:00 會顯示成 12:00
    const day = Array.from(slots.values())[0];
    const times = day.map((s) => s.time).sort();
    expect(times).toHaveLength(2); // 主貼一個時段、回覆 15 分鐘後另一個
    expect(times[0]).not.toBe(times[1]);

    // 回覆那個時段裡應該只有回覆（depth 1）
    const replySlot = day.find((s) => s.entries.some((e) => e.depth === 1))!;
    expect(replySlot.entries[0].item.id).toBe(101);
    expect(replySlot.entries[0].depth).toBe(1);
  });
});
