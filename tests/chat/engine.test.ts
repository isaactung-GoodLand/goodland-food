/**
 * 甘田 LINE AI 客服 — 決策引擎測試
 *
 * 守住的兩條線：
 *   1. 能答的 → 用 KB 原文回（不編答案）
 *   2. 不能答的 → 轉人工（不硬掰）
 *
 * holdout 題是**故意不在 KB 裡**的題目 —— 用來確認系統不會
 * 亂抓一條不相干的答案回客人。
 */

import { describe, it, expect } from 'vitest';
import { replyFor, classifyIntent, searchKb, newState } from '@/lib/chat/engine';
import { getKb } from '@/lib/chat/kb';

describe('KB 內容', () => {
  it('KB 有條目', () => {
    const kb = getKb();
    expect(kb.entries.length).toBeGreaterThan(30);
  });

  it('每條 entry 都要有 question / answer / source', () => {
    for (const e of getKb().entries) {
      expect(e.question, `question 缺: ${JSON.stringify(e)}`).toBeTruthy();
      expect(e.answer, `answer 缺: ${JSON.stringify(e)}`).toBeTruthy();
      expect(e.source, `source 缺: ${JSON.stringify(e)}`).toBeTruthy();
    }
  });

  it('不得出現未驗證的價格數字', () => {
    // 價格/單價是時效資訊，不可硬編在 KB
    for (const e of getKb().entries) {
      expect(e.answer).not.toMatch(/(每包|每盒|每罐|每台)?\s*(價格|售價)\s*[:：]\s*NT?\$?\s*\d/);
    }
  });
});

describe('意圖分類', () => {
  const cases: Array<[string, string]> = [
    ['免費領獎品加賴', 'spam'],
    ['這個東西太貴了很失望', 'complaint'],
    ['100g 多少錢', 'wholesale'],
    ['可以先寄兩包試喝嗎', 'wholesale'],
    ['我要做經銷代理', 'wholesale'],
    ['訂單貨號12345出貨了嗎', 'support'],
    ['煮茶機要煮多久', 'product'],
    ['你好', 'chitchat'],
    ['今天股市會漲嗎', 'other'],
  ];

  for (const [q, want] of cases) {
    it(`「${q}」→ ${want}`, () => {
      expect(classifyIntent(q)).toBe(want);
    });
  }

  it('「立陶宛淡奶為什麼由台灣的甘田代理」是事實型不是高意圖', () => {
    // 陷阱：「代理」同時是高意圖關鍵字與事實型問題的用詞
    expect(classifyIntent('立陶宛淡奶為什麼由台灣的甘田代理')).not.toBe('wholesale');
  });
});

describe('可回答的問題 → 用 KB 原文回', () => {
  const cases: Array<[string, string]> = [
    ['快速煮茶機跟一般煮茶爐有什麼不同', '上煮下保溫'],
    ['三點三拼配茶的茶葉來自哪裡', '斯里蘭卡'],
    ['立陶宛淡奶為什麼由台灣的甘田代理', '2021'],
    ['甘田的公司登記資料是哪裡', '82945771'],
    ['可以買到三點三的產品嗎', '蝦皮'],
    ['你們電話是多少', '0933-885-114'],
    ['煮茶機要煮多久', '8 分鐘'],
  ];

  for (const [q, mustContain] of cases) {
    it(`「${q}」→ 答案含「${mustContain}」`, () => {
      const { reply, decision } = replyFor(q, newState());
      expect(decision.kind).toBe('answer');
      expect(reply).toContain(mustContain);
    });
  }
});

describe('不能回答的問題 → 轉人工', () => {
  const cases = [
    '100g 多少錢',
    '可以先寄兩包試喝嗎',
    '我要做經銷代理',
    '訂單貨號12345出貨了嗎',
    '這個東西太貴了很失望',
  ];

  for (const q of cases) {
    it(`「${q}」→ needsHuman`, () => {
      const { decision } = replyFor(q, newState());
      expect(decision.needsHuman).toBe(true);
      expect(['escalate', 'handoff']).toContain(decision.kind);
    });
  }

  it('廣告 → 不回不回傳', () => {
    const { reply, decision } = replyFor('免費領獎品加賴', newState());
    expect(decision.kind).toBe('ignore');
    expect(reply).toBeNull();
    expect(decision.needsHuman).toBe(false);
  });
});

describe('連續未命中 → 轉人工', () => {
  it('第一輪未命中 → 先釐清，不轉人工', () => {
    const { decision } = replyFor('你們會不會吃小孩', newState());
    expect(decision.kind).toBe('handoff');
    expect(decision.needsHuman).toBe(false);
  });

  it('第二輪仍未命中 → 轉人工', () => {
    const state = { missCount: 1, turns: [] };
    const { decision } = replyFor('你們會不會吃小孩', state);
    expect(decision.kind).toBe('escalate');
    expect(decision.needsHuman).toBe(true);
  });
});

describe('holdout（KB 沒有的題目不得亂答）', () => {
  const holdout = [
    '今天股市會漲嗎',
    '你們會不會吃小孩',
    '台北捷運怎麼搭',
    '幫我寫一段 Python 程式碼',
    'Trump 是誰',
  ];

  for (const q of holdout) {
    it(`「${q}」→ 不得回 answer`, () => {
      const { decision } = replyFor(q, newState());
      expect(decision.kind).not.toBe('answer');
    });
  }
});

describe('檢索品質', () => {
  it('分數門檻有效：低相關題目不應命中', () => {
    const hits = searchKb('今天股市會漲嗎');
    for (const h of hits) {
      expect(h.score).toBeGreaterThanOrEqual(0.18);
    }
  });

  it('完全無關題目最好零命中', () => {
    const hits = searchKb('幫我寫一段 Python 程式碼');
    expect(hits.length).toBeLessThanOrEqual(1);
  });
});
