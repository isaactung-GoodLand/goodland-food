/**
 * 甘田 AI 客服 — 知識庫（KB）建構
 *
 * ⭐ 單一事實來源是 `src/lib/company-facts.ts`。
 *    這裡**不另存一份資料**，而是把它轉成可檢索的條目。
 *    → 事實改了（改 company-facts.ts），KB 自動跟著改，不會過期。
 *
 * 設計原則（對外客服的底線）
 * --------------------------------
 * 1. 零幻覺：每條 answer 都是 canonical 事實原文，不推論、不改寫數字。
 * 2. 價格 / 庫存 / 交期 → 一律標「需確認」，不在這裡報數字。
 * 3. 每條 entry 帶 source → 回覆可追溯。
 */

import { COMPANY, REGISTRY } from '../company-facts';

/** KB 條目 */
export interface KbEntry {
  type:
    | 'faq'
    | 'fact'
    | 'product'
    | 'product_spec'
    | 'spec'
    | 'history'
    | 'press'
    | 'b2b'
    | 'contact'
    | 'catalog';
  question: string;
  answer: string;
  source: string;
  /** 供檢索用的額外關鍵字 */
  keywords?: string[];
}

// ─────────────────────────────────────────────────────────────
// 條目建構
// ─────────────────────────────────────────────────────────────

export function buildEntries(): KbEntry[] {
  const e: KbEntry[] = [];

  // ── FAQ（canonical 原文）──────────────────────────────
  for (const f of COMPANY.faq) {
    e.push({
      type: 'faq',
      question: f.q,
      answer: f.a,
      source: 'company-facts.ts#faq',
      keywords: faqKeywords(f.q),
    });
  }

  // ── 基本資料 ─────────────────────────────────────────
  const base: Array<[string, string]> = [
    ['公司全名', `${COMPANY.legalName}（${COMPANY.legalNameEn}）`],
    ['品牌', `${COMPANY.brandName} / ${COMPANY.brandNameEn}，產品品牌為 ${COMPANY.productBrand}（${COMPANY.productBrandEn}）`],
    ['品牌創立年份', `${COMPANY.founded} 年。${COMPANY.foundedNote}`],
    ['統一編號', REGISTRY.unifiedNumber],
    ['負責人', REGISTRY.responsiblePerson],
    ['設立登記核准日期', `${REGISTRY.approvedOn}（${REGISTRY.registrationAuthority}）`],
    ['公司登記地址', REGISTRY.registeredAddress],
    ['營業地址', COMPANY.address.street],
    ['Email', COMPANY.email],
    ['電話', COMPANY.phone],
    ['營業時間', COMPANY.openingHours.join('、')],
    ['市場範圍', COMPANY.markets.join('、')],
    ['業務範圍', COMPANY.serviceArea],
    ['零售通路', COMPANY.retailChannels.join('、')],
  ];
  for (const [k, v] of base) {
    e.push({
      type: 'fact',
      question: `甘田的${k}是什麼？`,
      answer: v,
      source: 'company-facts.ts#基本資料',
      keywords: [k, k.replace('公司', '')],
    });
  }

  // ── 產品 ─────────────────────────────────────────────
  for (const p of COMPANY.products) {
    e.push({
      type: 'product',
      question: `${p.name}是什麼？`,
      answer: p.description,
      source: 'company-facts.ts#products',
      keywords: [p.name, p.category, ...productKeywords(p.name)],
    });
  }

  // ── B2B ──────────────────────────────────────────────
  e.push({
    type: 'b2b',
    question: '甘田的目標客群是什麼？',
    answer: COMPANY.b2b.audience,
    source: 'company-facts.ts#b2b',
    keywords: ['B2B', '客群', '通路', '合作對象'],
  });
  e.push({
    type: 'b2b',
    question: '甘田提供什麼合作價值？',
    answer: COMPANY.b2b.value,
    source: 'company-facts.ts#b2b',
    keywords: ['合作價值', 'B2B', '好處'],
  });

  // ── 沿革 ─────────────────────────────────────────────
  for (const m of COMPANY.milestones) {
    e.push({
      type: 'history',
      question: `${m.year} 年甘田做了什麼？`,
      answer: m.text,
      source: 'company-facts.ts#milestones',
      keywords: [m.year, '沿革', '歷史'],
    });
  }

  // ── 媒體報導 ─────────────────────────────────────────
  for (const p of COMPANY.press) {
    e.push({
      type: 'press',
      question: `甘田有被${p.outlet}報導嗎？`,
      answer: `有。${p.outlet}：${p.topic}`,
      source: 'company-facts.ts#press',
      keywords: [p.outlet, '媒體', '報導', '新聞'],
    });
  }

  return e;
}

/** 從問題文字抽出檢索關鍵字（去停用詞）。 */
const STOP = new Set([
  '是', '的', '了', '嗎', '呢', '什', '麼', '怎', '樣', '有', '在',
  '和', '與', '及', '你', '我', '們', '它', '這', '那', '哪', '個',
  '請', '問', '一下', '可以', '能不能', '想', '要', '不', '會',
]);

function faqKeywords(q: string): string[] {
  const out: string[] = [];
  const cjk = /[一-鿿]{2,6}/g;
  let m: RegExpExecArray | null;
  while ((m = cjk.exec(q)) !== null) {
    const t = m[0];
    if (!STOP.has(t)) out.push(t);
  }
  const alnum = /[A-Za-z0-9]{2,}/g;
  while ((m = alnum.exec(q)) !== null) out.push(m[0]);
  const seen: Record<string, true> = {};
  return out.filter((t) => {
    if (seen[t]) return false;
    seen[t] = true;
    return true;
  });
}

function productKeywords(name: string): string[] {
  const map: Record<string, string[]> = {
    三點三拼配茶: ['三點三', '拼配茶', '斯里蘭卡', '茶葉', '散茶', '茶包'],
    立陶宛淡奶: ['淡奶', '奶水', '立陶宛', '鮮奶', '蒸發'],
    快速煮茶機: ['煮茶機', '設備', '沖煮', '8分鐘', '保溫'],
  };
  for (const [k, v] of Object.entries(map)) {
    if (name.includes(k)) return v;
  }
  return [name];
}

// ─────────────────────────────────────────────────────────────
// 產品規格（來源：/three-thirty 與 /machine 頁面文案）
//
// ⚠️ 這些是**頁面上的規格描述**，非 company-facts.ts。
//    所以獨立標 source，萬一官網改版要回來同步這裡。
// ─────────────────────────────────────────────────────────────

export const PRODUCT_SPECS: Array<{
  question: string;
  answer: string;
  keywords: string[];
  source: string;
}> = [
  {
    question: '三點三拼配茶有什麼規格？',
    answer:
      '來自斯里蘭卡高山茶園,五種茶葉比例拼配 — 重現 1960 年代香港茶餐廳的茶膽風味。每包 12g、20 包 / 盒（240g）、冷萃與熱沖兩用。',
    keywords: ['三點三', '拼配茶', '12g', '240g', '茶包', '斯里蘭卡', '規格'],
    source: 'goodland-food.vercel.app/three-thirty',
  },
  {
    question: '立陶宛淡奶有什麼規格？',
    answer:
      '立陶宛當地牧場的低脂鮮乳,經低溫蒸發成港式奶茶專用比例。卡關中國後由甘田接手代理。400ml 罐裝、一箱 24 罐、未開封常溫 18 個月。',
    keywords: ['淡奶', '奶水', '400ml', '24罐', '立陶宛', '規格', '保存'],
    source: 'goodland-food.vercel.app/three-thirty',
  },
  {
    question: '三點三即沖茶飲有什麼規格？',
    answer:
      '絲襪奶茶、凍檸茶、鴛鴦 — 沖氮包裝,辦公室、飯店、便利商店都好用。隨手包 25g、12 入盒裝、熱水 30 秒即沖。',
    keywords: ['即沖', '絲襪奶茶', '凍檸茶', '鴛鴦', '25g', '30秒', '規格'],
    source: 'goodland-food.vercel.app/three-thirty',
  },
  {
    question: '快速煮茶機要煮多久？可以出幾壺？',
    answer:
      '煮茶時間 8 分鐘、同時出茶 2 壼。全球首創「上煮下保溫」一體式結構、智慧溫控曲線 90°C → 100°C、專利高腳出茶口（不滴、不灑、不燙手）、食品級不鏽鋼茶膽可拆洗、獨立包裝茶包專用槽位，可用即沖茶包、拼配散茶、茶磚。',
    keywords: ['煮茶機', '煮多久', '幾分鐘', '幾壺', '保溫', '規格', '出茶'],
    source: 'goodland-food.vercel.app/machine',
  },
  {
    question: '快速煮茶機有提供 B2B 合作嗎？',
    answer:
      '我們提供完整 B2B 套件 — 機器、保養、首批茶材、教育訓練。歡迎經銷夥伴、茶餐廳業者、食品廠來信索取。',
    keywords: ['煮茶機', 'B2B', '經銷', '合作', '套件'],
    source: 'goodland-food.vercel.app/machine',
  },
  {
    question: '甘田怎麼聯絡？',
    answer: `Email：${COMPANY.email}；電話：${COMPANY.phone}（營業時間 ${COMPANY.openingHours.join('、')}）；地址：${COMPANY.address.street}。`,
    keywords: ['聯絡', 'contact', 'email', '電話', '地址', '聯繫'],
    source: 'goodland-food.vercel.app/contact',
  },
];

// ─────────────────────────────────────────────────────────────
// 完整 KB
// ─────────────────────────────────────────────────────────────

export interface KnowledgeBase {
  entries: KbEntry[];
  contact: {
    email: string;
    phone: string;
    hours: string;
    address: string;
  };
  guardrails: string[];
  handoff_rule: string;
}

let _cached: KnowledgeBase | null = null;

export function getKb(): KnowledgeBase {
  if (_cached) return _cached;
  const entries = [...buildEntries(), ...PRODUCT_SPECS.map((s) => ({
    type: 'product_spec' as const,
    question: s.question,
    answer: s.answer,
    source: s.source,
    keywords: s.keywords,
  }))];
  _cached = {
    entries,
    contact: {
      email: COMPANY.email,
      phone: COMPANY.phone,
      hours: COMPANY.openingHours.join('、'),
      address: COMPANY.address.street,
    },
    guardrails: [
      '不得承諾療效、疾病預防或治療效果。',
      '不得對成分、檢驗、保存期限做未經證實的保證。',
      '涉及疾病診斷、處方用藥、超過食品答詢範圍的問題 → 不推論、不承諾，轉真人。',
      '價格、庫存、交付日期等時效資訊 → 說明需確認，不憑空報數字。',
      '不回答與甘田產品無關的比較或競品內部資訊。',
      '無法從知識庫回答時 → 說明需轉交團隊確認，不編答案。',
    ],
    handoff_rule:
      '命中 KB 但問題屬高意圖（報價/大量採購/試煮樣品/經銷代理），或連續兩輪無法回答 → 轉真人並附對話摘要。',
  };
  return _cached;
}
