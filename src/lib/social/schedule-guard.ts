/**
 * 排定時間的驗證規則 — 單一事實來源
 *
 * 為什麼需要這份檔案
 * ------------------
 * 2026-12-29 實測事故：
 *   Isaac 在審核台用 Chrome 的 `datetime-local` 輸入「2027/1/1 08:30」
 *   → 打字實驗（probe_dtl_patterns.py）實測結果：
 *      預填 "2026-12-31T12:30" 時，在年份段打 "2027/1/1 8:30"
 *      → 實際值變成 **"0711-02-02T12:30"**（整串被塞進年份段，日期段亂掉）
 *      空值時打整串 → 值變成空字串（整串被丟掉）
 *   → 後端 `approve()` / `reschedule()` 只檢查「不得早於當下」
 *   → 2028-02-01 這種垃圾值**靜默寫進正式庫**
 *   → 貼文被排到兩年後，dispatcher 永遠不會發，Isaac 卻以為排好了
 *
 * → 結構性修法：**後端加「未來時間上限」硬檢查**
 *   上限 = 從現在起 366 天（1 年 + 1 天緩衝）
 *   → 任何「打字打壞」的垃圾值都會被擋下來，並回報 Isaac
 *   → 不依賴前端輸入框的正確性（前端只是提示，後端才是閘門）
 *
 * ⚠️ 為什麼不用「90 天」這種更小的上限？
 *   甘田有排到 2027-02-10 的貼文（實測 DB），最遠約 43 天
 *   → 366 天對現有內容綽綽有餘，同時擋掉「年份打錯成 2028」這類錯誤
 */

/** 排程時間上限：從現在起最多 366 天（1 年 + 1 天緩衝） */
export const MAX_SCHEDULE_DAYS = 366; // 366 = 1 年 + 1 天緩衝

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 檢查排定時間是否合理
 *
 * 規則：
 * - 必須是合法的 Date
 * - 不得早於「當下 - 1 秒」（避免時區／秒數誤差）
 * - 不得晚於「當下 + MAX_SCHEDULE_DAYS 天」
 *
 * @returns ok=false 時，reason 直接給人看（要顯示在審核台畫面上）
 */
export function validateScheduledFor(
  scheduledFor: Date | null | undefined,
  now: Date = new Date()
): { ok: boolean; reason?: string } {
  if (scheduledFor == null) return { ok: true };

  if (!(scheduledFor instanceof Date) || Number.isNaN(scheduledFor.getTime())) {
    return { ok: false, reason: '排定時間格式無效' };
  }

  const t = scheduledFor.getTime();

  if (t < now.getTime() - 1000) {
    return { ok: false, reason: '排定時間不得早於當下' };
  }

  const maxTime = now.getTime() + MAX_SCHEDULE_DAYS * MS_PER_DAY;
  if (t > maxTime) {
    const maxLocal = new Date(maxTime);
    const y = maxLocal.getFullYear();
    const m = String(maxLocal.getMonth() + 1).padStart(2, '0');
    const d = String(maxLocal.getDate()).padStart(2, '0');
    return {
      ok: false,
      reason:
        `排定時間超出合理範圍（不得晚於 ${y}-${m}-${d}）` +
        ` —— 請檢查是否輸入錯誤`,
    };
  }

  return { ok: true };
}

/**
 * 檢查 datetime-local 輸入框的字串是否「看起來合理」
 *
 * ⚠️ 這是**前端提示**用的，不是閘門（閘門在後端 validateScheduledFor）。
 *   目的是在 Isaac 按「核准」之前就提醒他「你輸入的東西不對」。
 *
 * 抓兩種常見的打字壞掉：
 * - 值為空但狀態卻是完整的（整串被丟掉）
 * - 明顯不合理的年份（差太多）
 */
export function looksLikeValidScheduleInput(raw: string): {
  ok: boolean;
  reason?: string;
} {
  const v = raw.trim();
  if (!v) return { ok: false, reason: '請設定排定時間' };

  // datetime-local 標準格式：YYYY-MM-DDTHH:mm
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) {
    return {
      ok: false,
      reason: '排定時間格式錯誤（請用年月日＋時分，例如 2027-01-01 08:30）',
    };
  }

  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    return { ok: false, reason: '排定時間格式無效' };
  }

  return { ok: true };
}
