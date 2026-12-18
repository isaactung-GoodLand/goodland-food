/**
 * 甘田 AI 客服 — KB 檢索 + 回覆決策引擎
 *
 * 純邏輯層，離線可跑（不依賴 LLM、不依賴網路）。
 *
 * ⭐ 三層防線（這是這支客服最重要的地方）
 *
 *   1. 意圖層  → 判斷這題「能不能自動答」
 *   2. 檢索層  → KB 命中 + 分數門檻
 *   3. 紅線層  → 報價/庫存/客訴/疾病 一律不自動答，轉真人
 *
 * 回覆型態：
 *   kind = "answer"    → 直接回客人
 *   kind = "escalate"  → 回客人「已轉交專人」+ 同時把問題回傳給 Isaac
 *   kind = "handoff"   → 不回客人（等人工），只回傳給 Isaac
 *   kind = "ignore"    → 廣告/雜訊，不回不回傳
 */

import { getKb, type KbEntry } from './kb';

// ─────────────────────────────────────────────────────────────
// 關鍵字表
// ─────────────────────────────────────────────────────────────

/** 廣告 / 垃圾 */
const SPAM_KW = [
  '廣告', '抽獎', '刮刮樂', '中獎', '免費領', '免費送', '加賴',
  '分享賺', '限時搶', '點擊連結', 'buy now', 'sponsored', 'promo code',
  '折扣碼', '優惠碼', '特價連結', '限時特價', '加line好友賺', '投資報酬',
];

/**
 * 高意圖 → 一定要轉人工（報價/大量/試樣品/代理）
 *
 * ⚠️ 關鍵陷阱：「代理」「經銷」同時是**事實型問題**的用詞。
 *   「立陶宛淡奶為什麼由台灣的甘田代理？」= 事實查詢，KB 有答案。
 *   「我要做經銷代理」= 高意圖，要人工。
 *   → 所以高意圖不能只放單詞，必須帶**動作語境**。
 */
const HIGH_INTENT_KW = [
  '多少錢', '價格', '報價', '報價單', '費用', '怎麼買', '哪裡買', '訂購',
  '下單', '有貨', '現貨', '庫存', '寄', 'sample', '樣品', '試喝', '試煮',
  '免費試', '加盟', '批發', '大量',
  '起訂量', '供貨', '進貨', '詢價', '團購', '客製', '客製化',
  '經銷商', '合約', '簽約', 'moq', '最小訂量', '試喝包', '發票', '報帳',
];

/** 高意圖的「動作語境」：必須連著動詞／第一人稱才成立 */
const HIGH_INTENT_CONTEXT: Array<[RegExp, string]> = [
  [/我要.{0,4}(代理|經銷|加盟|批發)/, '代理/經銷/加盟'],
  [/(想|準備|可以|能否|想找).{0,6}(代理|經銷|加盟|批發)/, '代理/經銷/加盟'],
  [/(代理|經銷)權/, '代理權'],
  [/(免費|免費寄|寄).{0,4}(試喝|試煮|樣品)/, '索取試樣品'],
  [/(可以|能不能|能).{0,4}寄/, '寄送/樣品'],
  [/總代理|獨家代理|經銷合作/, '代理合作'],
  [/(要|想|需要|請).{0,4}(報價|報價單|價目表)/, '索取報價'],
  [/(開|核|出).{0,3}發票/, '發票/報帳'],
];

/** 客訴 → 一律人工 */
const COMPLAINT_KW = [
  '客訴', '抱怨', '不滿', '退貨', '退費', '退款', '難喝', '太甜',
  '太鹹', '變質', '過期', '失望', '投訴', '寄錯', '破損', '漏液',
  '品質不良', '瑕疵', '和你們說的不一樣', '踩雷', '差評', '誇張',
];

/** 訂單/物流/付款 → KB 不可能有答案，要查系統 */
const SUPPORT_KW = [
  '訂單', '物流', '付款', '匯款', '轉帳', '出貨', '寄送', '運費',
  '送貨', '多久到', '配送', '信用卡', '收據', '貨號', '到貨',
  '未收到', '收不到', '查詢單', '自取', '到店', '領取', '領茶', '展場',
  '營業時間', '地址',
];

/** 產品/事實型 → KB 可以答 */
const PRODUCT_KW = [
  '三點三', '拼配茶', '拼茶', '淡奶', '奶水', '煮茶機', '斯里蘭卡',
  '立陶宛', '絲襪奶茶', '茶包', '抹茶', '茉香', '錫蘭', '凍檸', '鴛鴦',
  '紅茶', '綠茶', '產品', '介紹', '成分', '產地', '規格', '容量', '口味',
  '保存', '素食', '怎麼煮', '怎麼泡', '沖泡', '保溫', '批次', '品牌',
  '公司', '登記', '統一編號', '沿革', '歷史', '報導', '媒體', '通路',
];

/** 寒暄 */
const CHITCHAT_KW = [
  '你好', '哈囉', 'hello', 'hi', '嗨', '謝謝', '感謝', '辛苦了',
  '早安', '午安', '晚安', '在嗎',
];

// ─────────────────────────────────────────────────────────────
// 檢索
// ─────────────────────────────────────────────────────────────

function norm(s: string): string {
  return (s || '').trim().toLowerCase();
}

function hasKw(text: string, kws: string[]): boolean {
  const t = norm(text);
  return kws.some((k) => t.indexOf(k.toLowerCase()) >= 0);
}

/** 正規化後取字元 bigram（中文以字為單位，比整詞比對穩）。 */
function bigrams(s: string): Set<string> {
  const clean = (s || '').toLowerCase().replace(/[^\w一-鿿]+/g, '');
  const out = new Set<string>();
  if (clean.length === 0) return out;
  if (clean.length === 1) {
    out.add(clean);
    return out;
  }
  for (let i = 0; i < clean.length - 1; i++) out.add(clean.slice(i, i + 2));
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  a.forEach((v) => {
    if (b.has(v)) inter++;
  });
  return inter / (a.size + b.size - inter);
}

/** 抽出查詢中的詞塊（中文 2–6 字、英文數字 2+）。 */
export function extractTokens(text: string): string[] {
  const out: string[] = [];
  const cjk = /[一-鿿]{2,6}/g;
  let m: RegExpExecArray | null;
  while ((m = cjk.exec(text || '')) !== null) out.push(m[0]);
  const alnum = /[A-Za-z0-9]{2,}/g;
  while ((m = alnum.exec(text || '')) !== null) out.push(m[0]);
  return out;
}

export interface KbHit {
  score: number;
  entry: KbEntry;
}

/**
 * 檢索 KB。
 *
 * @param threshold 分數門檻。低門檻（0.18）但要求有實質重疊，
 *                  避免「亂答」——靠 holdout 測試守住這條線。
 */
export function searchKb(
  query: string,
  topK = 3,
  threshold = 0.18,
): KbHit[] {
  const kb = getKb();
  const q = bigrams(query);
  const tokens = extractTokens(query);
  const scored: KbHit[] = [];

  for (const entry of kb.entries) {
    let best = jaccard(q, bigrams(entry.question));

    // 條目自帶關鍵字
    const kws = entry.keywords || [];
    for (const kw of kws) {
      best = Math.max(best, jaccard(q, bigrams(kw)));
      // 查詢詞塊完全落在關鍵字裡 → 強命中
      for (const t of tokens) {
        if (kw.indexOf(t) >= 0 && t.length >= 2) {
          best = Math.max(best, 0.55);
          break;
        }
      }
    }

    // 查詢詞塊直接出現在條目問題中
    for (const t of tokens) {
      if (t.length >= 2 && entry.question.indexOf(t) >= 0) {
        best = Math.max(best, 0.5);
        break;
      }
    }

    scored.push({ score: Math.round(best * 1000) / 1000, entry });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.filter((h) => h.score >= threshold).slice(0, topK);
}

// ─────────────────────────────────────────────────────────────
// 意圖
// ─────────────────────────────────────────────────────────────

export type Intent =
  | 'spam'
  | 'complaint'
  | 'wholesale'
  | 'support'
  | 'product'
  | 'chitchat'
  | 'other';

export function matchHighIntentContext(text: string): string[] {
  const t = norm(text);
  const out: string[] = [];
  for (const [pat, label] of HIGH_INTENT_CONTEXT) {
    if (pat.test(t)) out.push(label);
  }
  return out;
}

export function classifyIntent(text: string): Intent {
  const t = norm(text);
  if (hasKw(t, SPAM_KW)) return 'spam';
  if (hasKw(t, COMPLAINT_KW)) return 'complaint';
  if (hasKw(t, HIGH_INTENT_KW) || matchHighIntentContext(t).length > 0) {
    return 'wholesale';
  }
  if (hasKw(t, SUPPORT_KW)) return 'support';
  if (hasKw(t, PRODUCT_KW)) return 'product';
  if (hasKw(t, CHITCHAT_KW) && t.length <= 8) return 'chitchat';
  return 'other';
}

// ─────────────────────────────────────────────────────────────
// 決策
// ─────────────────────────────────────────────────────────────

export type ReplyKind = 'answer' | 'escalate' | 'handoff' | 'ignore';

export interface ChatState {
  /** 連續未命中次數 */
  missCount: number;
  /** 對話摘要（用於轉真人時附帶） */
  turns: string[];
}

export function newState(): ChatState {
  return { missCount: 0, turns: [] };
}

export interface Decision {
  kind: ReplyKind;
  intent: Intent;
  question: string;
  reply: string | null;
  needsHuman: boolean;
  reason: string;
  kbSource: string | null;
  kbQuestion: string | null;
  kbScore: number;
  highIntentTags: string[];
}

const TAIL =
  '\n\n有其他想了解的部分，或想進一步洽談合作，歡迎來信或來電。';

export function replyFor(text: string, state?: ChatState): {
  reply: string | null;
  decision: Decision;
} {
  const st = state || newState();
  const intent = classifyIntent(text);

  const base: Decision = {
    kind: 'answer',
    intent,
    question: text,
    reply: null,
    needsHuman: false,
    reason: '',
    kbSource: null,
    kbQuestion: null,
    kbScore: 0,
    highIntentTags: [],
  };

  // 1. 廣告 → 不理
  if (intent === 'spam') {
    return {
      reply: null,
      decision: { ...base, kind: 'ignore', reason: '判定為廣告/垃圾訊息' },
    };
  }

  // 2. 寒暄
  if (intent === 'chitchat') {
    return {
      reply:
        '您好，這裡是甘田食品科技，謝謝您的訊息！有任何產品或合作問題都可以問我們。',
      decision: { ...base, reason: '寒暄' },
    };
  }

  // 3. 客訴 → 一律人工
  if (intent === 'complaint') {
    return {
      reply:
        '非常抱歉造成您不好的體驗，這部分我們一定認真處理，已請專人協助確認。稍後會由專人與您聯繫，謝謝。',
      decision: {
        ...base,
        kind: 'escalate',
        needsHuman: true,
        reason: '客訴類問題一律轉人工，不自動答',
      },
    };
  }

  // 4. 高意圖 → 即使 KB 命中也要人工
  if (intent === 'wholesale') {
    const hits = searchKb(text, 2);
    return {
      reply:
        '謝謝您的詢問！這部分我們需要由專人確認後回覆您，方便留下您的聯絡方式（電話或 Email）嗎？',
      decision: {
        ...base,
        kind: 'escalate',
        needsHuman: true,
        reason: '高意圖（報價/數量/代理/樣品）→ 依紅線不自動答',
        kbQuestion: hits.length > 0 ? hits[0].entry.question : null,
        kbSource: hits.length > 0 ? hits[0].entry.source : null,
        kbScore: hits.length > 0 ? hits[0].score : 0,
        highIntentTags: matchHighIntentContext(text),
      },
    };
  }

  // 5. 一般產品/事實型 → 查 KB
  const hits = searchKb(text, 3);
  if (hits.length > 0) {
    const top = hits[0];
    return {
      reply: `${top.entry.answer}${TAIL}`,
      decision: {
        ...base,
        reason: 'KB 命中',
        kbSource: top.entry.source,
        kbQuestion: top.entry.question,
        kbScore: top.score,
      },
    };
  }

  // 6. 連續兩輪未命中 → 轉人工
  const miss = st.missCount + 1;
  if (miss >= 2) {
    return {
      reply:
        '謝謝您的訊息，這部分我們需要再請專人確認後回覆您，麻煩提供您的聯絡方式（電話或 Email），謝謝。',
      decision: {
        ...base,
        kind: 'escalate',
        needsHuman: true,
        reason: `連續 ${miss} 輪 KB 未命中 → 轉人工`,
      },
    };
  }

  // 6b. 訂單/物流/付款類 → KB 不可能有答案 → 直接轉人工
  if (intent === 'support') {
    return {
      reply:
        '謝謝您的訊息！麻煩提供您的訂單編號或購買時間，我們會請專人立即為您查詢並回覆，謝謝。',
      decision: {
        ...base,
        kind: 'escalate',
        needsHuman: true,
        reason: '訂單/物流類需查系統，KB 無此資料 → 直接轉人工',
      },
    };
  }

  // 7. 第一輪未命中 → 先釐清
  return {
    reply:
      '您好，謝謝您的訊息！想先確認一下您想了解的部分——是關於三點三茶材、快速煮茶機，還是通路/合作洽詢呢？',
    decision: {
      ...base,
      kind: 'handoff',
      reason: 'KB 未命中且是第一輪 → 先釐清，不轉人工',
    },
  };
}
