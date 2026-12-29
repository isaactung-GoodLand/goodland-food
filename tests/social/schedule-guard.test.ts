/**
 * 排定時間閘門 + 群組核准回報的回歸測試
 *
 * 2026-12-29 實測事故（三個 bug）
 * --------------------------------
 * Bug 1：日期跳到 2028-02-01
 *   Chrome 的 `<input type="datetime-local">` 是**分段**輸入框。
 *   實測（probe_dtl_patterns.py，真實 Chrome 鍵盤事件）：
 *     預填 "2026-12-31T12:30"，在年份段打 "2027/1/1 8:30"
 *     → 實際值變成 **"0711-02-02T12:30"**（整串被塞進年份段）
 *     空值時打整串 → 值變成空字串（整串被丟掉）
 *   → 後端原本只擋「早於當下」→ 垃圾值靜默寫進正式庫
 *   → #5277 / #5280 / #5283 的 scheduled_for 全部變成 2028-02-01 08:30
 *   → 貼文被排到兩年後，dispatcher 永遠不會發，Isaac 卻以為排好了
 *
 * Bug 2：畫面顯示「已核准 0 則」
 *   群組核准時，已經是 approved 的 job 被「跳過」且不進 results
 *   → 前端只顯示 data.approved → 0 → 讓人以為核准失敗
 *
 * Bug 3：IG 的自回覆被退回後永遠無法再核准
 *   approveReplyChain 只撈 status='draft'
 *   → 被人工退回（rejected）的回覆永遠撈不到 → 自回覆不會發
 *   （實測：#5284 / #5285 是 rejected，但 IG 主貼 #5283 是 approved）
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_SCHEDULE_DAYS,
  looksLikeValidScheduleInput,
  validateScheduledFor,
} from '@/lib/social/schedule-guard';

const NOW = new Date('2026-12-29T12:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;

describe('validateScheduledFor —— 排定時間閘門', () => {
  it('拒絕 2028-02-01 這種「遠得離譜」的時間（Bug 1 的核心）', () => {
    const bad = new Date('2028-02-01T08:30:00+08:00');
    const r = validateScheduledFor(bad, NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('超出合理範圍');
  });

  it('拒絕任何超過 366 天的時間', () => {
    const justOver = new Date(NOW.getTime() + (MAX_SCHEDULE_DAYS + 1) * DAY);
    expect(validateScheduledFor(justOver, NOW).ok).toBe(false);
  });

  it('接受剛好在 366 天內的時間', () => {
    const justInside = new Date(NOW.getTime() + (MAX_SCHEDULE_DAYS - 1) * DAY);
    expect(validateScheduledFor(justInside, NOW).ok).toBe(true);
  });

  it('接受未來 3 天（甘田正常排程範圍）', () => {
    const ok = new Date(NOW.getTime() + 3 * DAY);
    expect(validateScheduledFor(ok, NOW).ok).toBe(true);
  });

  it('拒絕過去的時間', () => {
    const past = new Date(NOW.getTime() - 2 * DAY);
    const r = validateScheduledFor(past, NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('不得早於當下');
  });

  it('拒絕無效的 Date', () => {
    const r = validateScheduledFor(new Date('not-a-date'), NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('格式無效');
  });

  it('null / undefined → 放行（代表不排時間）', () => {
    expect(validateScheduledFor(null, NOW).ok).toBe(true);
    expect(validateScheduledFor(undefined, NOW).ok).toBe(true);
  });

  it('⚠️ 剛好等於「當下 - 1 秒」要放行（避免秒數誤差誤擋）', () => {
    const edge = new Date(NOW.getTime() - 1000);
    expect(validateScheduledFor(edge, NOW).ok).toBe(true);
  });
});

describe('looksLikeValidScheduleInput —— 前端格式檢查', () => {
  it('接受標準格式 2027-01-01T08:30', () => {
    expect(looksLikeValidScheduleInput('2027-01-01T08:30').ok).toBe(true);
  });

  it('⚠️「0711-02-02T12:30」是**合法格式**（年份 711 年）→ 靠範圍擋，不是格式擋', () => {
    // 實測 Chrome datetime-local 把整串吃進年份段後的實際值
    // ⚠️ 這個值格式完全合法（YYYY-MM-DDTHH:mm）→ 格式檢查擋不住
    //    → 真正擋住它的是「不得早於當下」（711 年在過去）
    //    → 這也是為什麼**必須**有範圍檢查，不能只靠格式檢查
    expect(looksLikeValidScheduleInput('0711-02-02T12:30').ok).toBe(true);

    const r = validateScheduledFor(new Date('0711-02-02T12:30+08:00'), NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('不得早於當下');
  });

  it('⚠️「0821-02-02T12:30」（實測 Chrome 打「2028/2/1 8:30」的值）要被擋', () => {
    // 實測：預填 "2026-12-31T12:30"，年份段打 "2028/2/1 8:30"
    //   → 實際值 "0821-02-02T12:30"（年份 821 年）
    const r = validateScheduledFor(new Date('0821-02-02T12:30+08:00'), NOW);
    expect(r.ok).toBe(false);
  });

  it('⚠️「2028-02-01T08:30」（年份看起來正常但太遠）要被擋', () => {
    // 格式完全合法、日期格式也對 → 只有「366 天上限」能擋
    const r = validateScheduledFor(new Date('2028-02-01T08:30:00+08:00'), NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('超出合理範圍');
  });

  it('拒絕空字串', () => {
    const r = looksLikeValidScheduleInput('');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('請設定排定時間');
  });

  it('拒絕「2027/1/1 08:30」這種非標準格式', () => {
    // ⚠️ 注意：datetime-local 的 value 一定是 YYYY-MM-DDTHH:mm
    //   斜線格式只會出現在「顯示值」，不會是 value → 所以擋掉是正確的
    expect(looksLikeValidScheduleInput('2027/1/1 08:30').ok).toBe(false);
  });
});
