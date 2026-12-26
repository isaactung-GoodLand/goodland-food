/**
 * Threads 自回串（自回串 / self-reply）的文案產生
 *
 * ⭐ 2026-12-26：配合「發布後 90 秒自回串 + 30 分鐘後再回一則」的爆款策略。
 *
 * 策略來源（2026-12-25 研究，workspace/threads-viral-playbook.md）：
 *   - §2.3 自回串：發文後 **90 秒內**自己回一則，是最乾淨的加速手段
 *   - §2.2 留言權重最高：留言要看**字數**，「Same!」兩字幾乎不計，超過 8 字才有意義
 *   - §3.1 貼文結構公式：鉤子 → 轉折 → 數據 → 二次轉折 → 結尾提問
 *   - §3.6 自回串腳本：要補「主文沒說完的」或「換個角度重述」，**不要複述**
 *   - §4 禁忌：結尾收得很完整 → 讀者無話可接；通用勵志話 → 零留言
 *
 * ⭐ Isaac 的要求：
 *   1. 回覆以**第一人稱**訴說
 *   2. 回覆帶**文青風**（文學性、有餘韻、不說教）
 *   3. 第一句用**問句**鉤住觀眾
 *
 * ⚠️ 設計原則：回覆不複述主文，而是**換一個視角**重新進入同一個主題，
 *    最後留一個對方能接的點（問句或半句話）。
 */

/** 回覆的兩種角色 */
export type ReplyRole =
  /** 90 秒那則：補充主文沒說完的（最常用） */
  | 'supplement'
  /** 30 分鐘那則：換個角度重述／自我提問 */
  | 'reflect';

/**
 * 文青風回覆的模板骨架。
 *
 * 每個模板都是：
 *   ① 問句鉤子（第一句）→ ② 文青風的第一人稱敘述 → ③ 留一個可接的點
 *
 * ⚠️ 這些模板**不含事實內容**（比例、數字、價格…）——
 *    事實要由內容池的 caption 決定，模板只負責「怎麼說」。
 *    避免在模板裡寫死數字 → 會跟內容對不上。
 */
interface ReplyTemplate {
  role: ReplyRole;
  /** 模板 id（記錄在 DB 方便追蹤哪個模板被用了） */
  id: string;
  /** 第一句：問句鉤子 */
  hook: string;
  /** 文青風的第一人稱敘述（{topic} 會被替換成主題短語） */
  body: string;
  /** 最後一句：留一個可接的點（問句） */
  closing: string;
}

/**
 * 模板庫。
 *
 * ⚠️ `{topic}` 佔位符：替換成該則貼文的主題短語。
 *    主題短語由 `deriveTopic()` 從主貼 caption 推導（取第一句的核心名詞）。
 *    若推導不出來 → 用 fallback（見 templates 的 fallbackTopic）。
 */
export const REPLY_TEMPLATES: ReplyTemplate[] = [
  {
    role: 'supplement',
    id: 'sup-1',
    hook: '你說這杯不對勁的時候，是在第幾口發現的？',
    body: '我也有過那種時候。\n\n不是第一口。是喝到一半，\n才發現自己一直在忍。\n\n忍的時候不會說出口，\n只會默默把下一杯的期望放低。\n\n{topic}這件事，\n真正難的從來不是懂不懂，\n是願不願意承認自己差在哪。',
    closing: '你卡住的地方，是哪一步？',
  },
  {
    role: 'supplement',
    id: 'sup-2',
    hook: '如果重來一次，你會先改哪一步？',
    body: '我猜你會先怪自己。\n\n我也是。\n\n怪了半年才發現，\n問題不在手，在順序。\n\n順序對了，\n手是什麼樣的手都不重要。\n\n{topic}的門檻不在技術，\n在肯不肯承認要重來。',
    closing: '你會先動哪一步？',
  },
  {
    role: 'supplement',
    id: 'sup-3',
    hook: '你有沒有遇過客人替你說出那句話？',
    body: '我遇過。\n\n他說：你們這個，跟我在外面喝的不一樣。\n\n我當下想解釋，\n後來想想，\n解釋是最沒用的反應。\n\n他說的對不對，\n其實他比我清楚。\n\n{topic}這件事我學到的是：\n先承認，再談怎麼做。',
    closing: '那次你怎麼回答？',
  },
  {
    role: 'reflect',
    id: 'ref-1',
    hook: '同樣的場景，你會有幾種做法？',
    body: '我的答案是三種。\n\n一種是慢，一種是穩，\n還有一種是快。\n\n我以前選快的。\n\n後來才懂，\n快的代價，是要有人一直站在那裡。\n\n{topic}真正難選的，\n不是選哪個，\n是選了之後誰來扛。',
    closing: '你會選哪一種？',
  },
  {
    role: 'reflect',
    id: 'ref-2',
    hook: '你覺得這件事該由誰決定？',
    body: '我以前覺得該由標準決定。\n\n後來發現不對。\n\n標準是給人喘氣用的，\n不是給人躲進去的。\n\n{topic}裡面，\n我越來越常把決定權交回給現場的人。\n\n因為現場的人才知道，\n今天這杯是怎麼回事。',
    closing: '你會交給誰？',
  },
  {
    role: 'reflect',
    id: 'ref-3',
    hook: '這杯如果是你，你會留下來嗎？',
    body: '我會。\n\n留，不代表滿意。\n\n留，是因為還想知道自己差在哪。\n\n走得更乾淨。\n\n但有些東西一走就找不回來了 ——\n那個味道、那個感覺、\n那個下午還沒說完的話。\n\n{topic}這件事我後來想通：\n留下來不是因為好，\n是因為還沒問完。',
    closing: '你問完了嗎？',
  },
];

/** 推不出主題時的備用字樣 */
const FALLBACK_TOPIC = '這件事';

/**
 * 從主貼 caption 推導「主題短語」。
 *
 * 做法：取第一個句子，砍掉開頭的鉤子形容詞，留下核心名詞片語。
 * 例：
 *   「有客人買了很大品牌的茶葉，說怎麼泡都出不來港式奶茶味。」
 *   → 「港式奶茶」
 *
 * ⚠️ 這是啟發式的，不是語意分析。目的是讓回覆讀起來跟得上主貼，
 *    不追求精確。推導不出來就用 FALLBACK_TOPIC（不影響可讀性）。
 */
export function deriveTopic(caption: string): string {
  const firstLine = (caption ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)[0];
  if (!firstLine) return FALLBACK_TOPIC;

  // 句末標點切掉
  const sentence = firstLine.replace(/[。？！!?,，、；;：:]+$/, '');

  // 取最後 3–6 個字作為「核心片語」（中文的主題通常在句尾）
  let tail = sentence.slice(-6);

  // ⚠️ 砍掉句尾片語開頭的虛詞/動詞（"來"、"說"、"喝"…）
  //    「…都出不來港式奶茶味」→ 「港式奶茶味」（不是「來港式奶茶味」）
  tail = tail.replace(/^[來說喝做用打買找想知要還很不沒沒再又只更最也會]+/, '');

  // 太短或包含常見虛詞 → 用備用
  if (tail.length < 3) return FALLBACK_TOPIC;
  if (/^(那|這個|那些|它|我|你|他|她)$/.test(tail)) return FALLBACK_TOPIC;

  return tail;
}

/**
 * 產生一則自回串的文案。
 *
 * @param caption 主貼的乾淨文字（已剝掉 marker）
 * @param role    回覆角色（supplement = 90 秒那則；reflect = 30 分鐘那則）
 * @param seed    隨機種子（用 job id 當 → 同時段不同內容，結果可重現）
 */
export function buildReplyText(
  caption: string,
  role: ReplyRole,
  seed: number
): { text: string; templateId: string } {
  const pool = REPLY_TEMPLATES.filter((t) => t.role === role);
  const candidates = pool.length > 0 ? pool : REPLY_TEMPLATES;
  // 用 seed 選模板 → 同 job 永遠得到同一則回覆（可重現，不會每次跑都變）
  const tpl = candidates[seed % candidates.length];

  const topic = deriveTopic(caption);
  const text = [tpl.hook, tpl.body.replace(/\{topic\}/g, topic), tpl.closing]
    .join('\n\n')
    .trim();

  return { text, templateId: tpl.id };
}

/**
 * 檢查回覆文案是否符合規則（給測試與審核台用）。
 *
 * @returns 問題清單（空 = 全部通過）
 */
export function validateReplyText(text: string): string[] {
  const issues: string[] = [];
  const t = (text ?? '').trim();

  if (!t) {
    issues.push('回覆是空的');
    return issues;
  }

  const firstLine = t.split('\n').map((l) => l.trim()).filter(Boolean)[0] ?? '';

  // ① 第一句要是問句
  if (!/[?？]$/.test(firstLine)) {
    issues.push(`第一句不是問句：「${firstLine.slice(0, 20)}…」`);
  }

  // ② 要有第一人稱
  if (!/[我咱]/.test(t)) {
    issues.push('沒有第一人稱（我／咱）');
  }

  // ③ 留言字數要 > 8 字才有意義（playbook §2.2）
  const chars = Array.from(t).length;
  if (chars < 9) {
    issues.push(`太短（${chars} 字），留言要超過 8 字才有意義`);
  }

  // ④ 上限（實測：500 字元，不是 bytes）
  if (chars > 500) {
    issues.push(`太長（${chars} 字），超過 500 字元上限`);
  }

  // ⑤ 禁忌：結尾提問（playbook §4「結尾收得很完整 → 讀者無話可接」）
  const lastLine = t.split('\n').map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? '';
  if (!/[?？]/.test(lastLine)) {
    issues.push('結尾不是問句 → 讀者會無話可接');
  }

  // ⑥ 禁忌：通用勵志話（playbook §4）
  if (/(繼續努力|相信過程|堅持就會|不放棄就會)/.test(t)) {
    issues.push('含通用勵志話 → 零留言');
  }

  return issues;
}
