import { describe, it, expect } from 'vitest';
import { deriveTopic, buildReplyText, validateReplyText } from '@/lib/social/reply-copy';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * ⭐ 2026-12-29：茶餐廳暗語篇的主貼第一句是「XX 是……？」句式，
 *    通常**不含「茶餐廳」** → 若沒有專屬規則，全部落到備用「做奶茶」
 *    → 同主題＋同模板 = **文字完全相同** → 撞去重閘門。
 *
 *    實測：DB 既有 90 則自回覆中已有 6 則 caption 完全相同。
 */

const POOL_DIR = '/home/ihermes/.hermes/profiles/secretary/workspace/research';

/** 27 篇暗語主貼的第一句（取自研究 JSON） */
const SLANG_FIRST_LINES: Array<{ id: string; first: string }> = [
  { id: 'c-s1', first: "茶走的「走」，跟走冰的「走」是反的？—— 我第一次聽到就搞錯了。" },
  { id: 'c-s2', first: '鴛鴦是一杯奶茶加咖啡？—— 對，但這兩個字有更老的由來。' },
  { id: 'c-s3', first: '靚仔靚女，是在叫服務生嗎？—— 我真的這樣問過。' },
  { id: 'c-s4', first: '加底跟扣底，到底差在哪？—— 我以為差在字，其實差在分量。' },
  { id: 'c-s5', first: '打爛，是打爛了什麼東西嗎？—— 聽起來像出事了。' },
  { id: 'c-s6', first: '走青的「青」，是綠色的意思嗎？—— 對了一半。' },
  { id: 'c-s7', first: '飛邊，是把吐司的邊飛掉嗎？—— 是真的切掉。' },
  { id: 'c-s8', first: '籮柚，是屁股的意思嗎？—— 對，是。但茶餐廳裡不是。' },
  { id: 'c-s9', first: '制水，是要修水管嗎？—— 差點以為水喉爆了。' },
  { id: 'c-s14', first: '一碗雲吞麵叫「細蓉」—— 老闆是太有文化了嗎？' },
  { id: 'c-s15', first: '「下火」粥 —— 點這碗是打算把火滅掉嗎？' },
  { id: 'c-s16', first: '茶餐廳落單講「走色」—— 走的是哪一種顏色？' },
  { id: 'c-s17', first: '「雙扣」—— 是要扣兩次錢嗎？' },
  { id: 'c-s18', first: '茶餐廳有一杯飲品叫「和尚跳海」—— 你敢點嗎？' },
  { id: 'c-s19', first: '「飛沙走奶」是什麼意思？—— 為什麼不直接叫「黑咖啡」？' },
  { id: 'c-s20', first: '茶餐廳裡「生春」，是生的春嗎？—— 一點都不是。' },
  { id: 'c-s21', first: '「攬住」，是叫你攬住什麼？—— 其實是一份三明治。' },
  { id: 'c-s22', first: '「兜亂」，是叫伙記別亂來嗎？—— 真的有點像在罵人。' },
  { id: 'c-s23', first: '爆轆跟甩色，一個爆炸一個甩開—— 差這麼遠？' },
  { id: 'c-s24', first: '涼茶，是廣東涼茶嗎？—— 不是，是凍奶茶。' },
  { id: 'c-s25', first: '茶餐廳喊「敗家仔」，是有人要破產嗎？—— 端上來的是阿華田。' },
  { id: 'c-s26', first: '在茶餐廳喊一聲「汪阿姐」，送上來的不是人，是一杯咖啡？' },
  { id: 'c-s27', first: '茶餐廳有人喊「肥妹」，你以為是在叫誰？' },
  { id: 'c-s28', first: '茶餐廳的「少甜」跟「走糖」，到底差在哪裡？' },
  { id: 'c-s29', first: '茶餐廳只點一杯飲品，為什麼帳單是兩杯的錢？' },
  { id: 'c-s30', first: '茶餐廳落單寫「C0T」，你當作是什麼密碼？' },
  { id: 'c-s31', first: '茶餐廳寫「印度老舉」，你以為是印度人上門了？' },
];

describe('deriveTopic — 茶餐廳暗語篇主題抽取', () => {
  it('27 篇暗語主貼都要抽出專屬主題（不得落到備用「做奶茶」）', () => {
    const fallbacks: string[] = [];
    for (const { id, first } of SLANG_FIRST_LINES) {
      const topic = deriveTopic(first);
      if (topic === '做奶茶') fallbacks.push(id);
    }
    expect(fallbacks).toEqual([]);
  });

  it('27 篇抽出的主題要互不相同（避免同模板撞出完全相同的回覆）', () => {
    const topics = SLANG_FIRST_LINES.map(({ first }) => deriveTopic(first));
    const dupes = topics.filter((t, i) => topics.indexOf(t) !== i);
    expect(dupes).toEqual([]);
  });

  it('抽出的主題要能接在三個模板位置都通順', () => {
    // 模板裡的銜接：{topic}這件事 / {topic}的門檻 / {topic}裡面
    const SUFFIXES = ['這件事', '的門檻', '裡面'];
    for (const { id, first } of SLANG_FIRST_LINES) {
      const topic = deriveTopic(first);
      for (const s of SUFFIXES) {
        const phrase = `${topic}${s}`;
        // 不能有重複詞、不能出現破碎中文（連續兩個相同字）
        expect(phrase).not.toMatch(/(.)\1{1,}/);
        expect(phrase.length).toBeGreaterThan(3);
      }
      expect(id).toBeTruthy();
    }
  });

  it('「走青」不應被「客人／老闆」規則搶走', () => {
    expect(deriveTopic('走青的「青」，是綠色的意思嗎？—— 對了一半。')).not.toBe('開店這件事');
  });

  it('「下火」不應被「客人／老闆」規則搶走', () => {
    expect(deriveTopic('「下火」粥 —— 點這碗是打算把火滅掉嗎？')).not.toBe('開店這件事');
  });

  it('既有主題規則仍然有效（迴歸保護）', () => {
    expect(deriveTopic('一壺的成本要算三件事 —— 你算過一杯的真實成本嗎？')).toBe(
      '一杯奶茶的成本'
    );
    expect(deriveTopic('冰室變茶餐廳，變的是名字還是客人？')).toBe('冰室');
    expect(deriveTopic('你泡不出港式奶茶味，是茶葉的問題還是配方的問題？')).toBe('港式奶茶');
    expect(deriveTopic('絲襪奶茶真的沒有絲襪嗎？')).toBe('絲襪奶茶');
  });
});

describe('buildReplyText — 暗語篇自回覆', () => {
  it('27 篇暗語主貼產生的回覆文字要互不相同（否則撞去重閘門）', () => {
    const texts = SLANG_FIRST_LINES.map(({ first }, i) => buildReplyText(first, 'supplement', 5000 + i).text);
    const dupes = texts.filter((t, i) => texts.indexOf(t) !== i);
    expect(dupes).toEqual([]);
  });

  it('產生的回覆要通過 validateReplyText（第一句問句、第一人稱、字數、結尾提問）', () => {
    for (const { id, first } of SLANG_FIRST_LINES) {
      const { text } = buildReplyText(first, 'supplement', 6000);
      const issues = validateReplyText(text);
      expect(issues, `${id}: ${issues.join('; ')}`).toEqual([]);
    }
  });

  it('reflect 角色也要通過驗證', () => {
    for (const { id, first } of SLANG_FIRST_LINES) {
      const { text } = buildReplyText(first, 'reflect', 7000);
      const issues = validateReplyText(text);
      expect(issues, `${id}: ${issues.join('; ')}`).toEqual([]);
    }
  });
});

describe('研究 JSON — 暗語文案本身', () => {
  const files = existsSync(POOL_DIR)
    ? readdirSync(POOL_DIR).filter((f) => f.startsWith('slang-batch-') && f.endsWith('.json'))
    : [];

  it('研究目錄裡有 4 批暗語文案', () => {
    expect(files.length).toBeGreaterThanOrEqual(4);
  });

  it('全部 27 篇：字元數 ≤460、CTA 在結尾、第一句是問句', () => {
    const items = files.flatMap((f) => JSON.parse(readFileSync(join(POOL_DIR, f), 'utf-8')));
    expect(items.length).toBeGreaterThanOrEqual(27);

    for (const it of items) {
      expect(Array.from(it.caption).length, `${it.id} caption 過長`).toBeLessThanOrEqual(460);
      expect(Array.from(it.caption_full).length, `${it.id} caption_full 過長`).toBeLessThanOrEqual(2200);
      expect(it.caption.trim().endsWith('https://lin.ee/hGCeV0A'), `${it.id} CTA 不在結尾`).toBe(true);
      expect(it.caption_full.trim().endsWith('https://lin.ee/hGCeV0A'), `${it.id} full CTA 不在結尾`).toBe(true);

      const first = it.caption.split('\n').filter(Boolean)[0] ?? '';
      expect(/[?？]/.test(first), `${it.id} 第一句不是問句：${first}`).toBe(true);
    }
  });

  it('全部 27 篇的 id 不重複', () => {
    const items = files.flatMap((f) => JSON.parse(readFileSync(join(POOL_DIR, f), 'utf-8')));
    const ids = items.map((i) => i.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});
