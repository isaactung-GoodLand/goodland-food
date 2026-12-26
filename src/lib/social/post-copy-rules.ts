/**
 * Threads 貼文的文案規則檢查
 *
 * ⭐ 2026-12-26：Isaac 的兩條要求
 *   1. **第一句用問句鉤住觀眾**
 *   2. **以第一人稱訴說**
 *
 * 加上 playbook（workspace/threads-viral-playbook.md 2026-12-25）的硬規則：
 *   - §2.2 留言要 > 8 字才有意義（「Same!」兩字幾乎不計）
 *   - §3.1 結構：鉤子 → 轉折 → 數據 → 二次轉折 → 結尾提問
 *   - §4 禁忌：結尾收得太完整 → 讀者無話可接；通用勵志話 → 零留言
 *   - §4 禁忌：明示互動誘餌（「留言告訴我」「標記朋友」）→ 壓低觸及
 *
 * ⚠️ 字數上限是 **500 字元**（不是 bytes）——
 *    2026-12-26 本團隊實測（scripts/probe-threads-text-limit.ts）：
 *    中文 500 字（1500 bytes）→ Threads 接受；501 字 → 拒絕。
 *    官方文件那句「emoji 按 UTF-8 bytes 算」與實測不符。
 */

import { charLength } from '@/lib/social/text-length';

/**
 * 檢查一則貼文文案。
 *
 * @param caption 乾淨文字（已剝掉 [TH] marker）
 * @returns 問題清單（空 = 全部通過）
 */
export function checkPostCopy(caption: string): string[] {
  const issues: string[] = [];
  const t = (caption ?? '').trim();

  if (!t) {
    issues.push('貼文是空的');
    return issues;
  }

  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  const firstLine = lines[0] ?? '';
  const lastLine = lines[lines.length - 1] ?? '';

  // ① 第一句要是問句（Isaac 的要求）
  if (!/[?？]$/.test(firstLine)) {
    issues.push(`第一句不是問句：「${firstLine.slice(0, 24)}」`);
  }

  // ② 要有第一人稱（Isaac 的要求）
  if (!/[我咱]/.test(t)) {
    issues.push('沒有第一人稱（我／咱）');
  }

  // ③ 字數 > 8（playbook §2.2：留言太短不計權重）
  const chars = charLength(t);
  if (chars < 9) {
    issues.push(`太短（${chars} 字），留言要超過 8 字才有意義`);
  }

  // ④ 上限 500 字元（實測）
  if (chars > 500) {
    issues.push(`太長（${chars} 字），超過 500 字元上限`);
  }

  // ⑤ 結尾要是問句（playbook §4：結論收完整 → 讀者無話可接）
  if (!/[?？]/.test(lastLine)) {
    issues.push('結尾不是問句 → 讀者會無話可接');
  }

  // ⑥ 通用勵志話（playbook §4）
  if (/(繼續努力|相信過程|堅持就會|不放棄就會|努力就有回報)/.test(t)) {
    issues.push('含通用勵志話 → 零留言');
  }

  // ⑦ 明示互動誘餌（playbook §4：2026 用戶已免疫）
  if (/(留言告訴我|標記朋友|tag 朋友|留言+1|留言加一)/i.test(t)) {
    issues.push('含互動誘餌 → 壓低觸及');
  }

  // ⑧ 直球業配 CTA（playbook §3.3：Threads 不是成交平台）
  if (/(快來購買|立即下單|點擊連結購買|限時優惠|馬上搶購)/.test(t)) {
    issues.push('含直球業配 CTA → 觸及會很慘');
  }

  return issues;
}

/**
 * 把一段文字的**第一句**改寫成問句（保留其餘內容）。
 *
 * 用於既有文案升級：把陳述句開頭改成問句。
 *
 * ⚠️ 這是機械式轉換 → 只適合「X 嗎？／X 對吧？」這類天然可轉的句子。
 *    轉不出來就回傳 null（呼叫端要自己寫，不要硬掰）。
 */
export function toQuestionFirstLine(sentence: string): string | null {
  const s = (sentence ?? '').trim().replace(/[。！？!?,，、；;：:]+$/, '');
  if (!s) return null;
  if (/[?？]$/.test(s)) return null; // 已經是問句

  // 「你們的X，每杯都Y嗎？」→ 直接加問號
  // 但要看起來像問句而不是陳述加問號。
  // 用「嗎？」結尾只在有「的…每…都」之類的修飾時才自然。
  if (/的.*每.*都/.test(s) || /有沒有|是不是|能不能|可不可以|要不要/.test(s)) {
    return `${s}嗎？`;
  }
  return null;
}
