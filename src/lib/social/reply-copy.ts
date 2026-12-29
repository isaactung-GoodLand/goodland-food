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

/**
 * 推不出主題時的備用字樣。
 *
 * ⚠️ 這個字樣要**能直接接在模板的各種位置**都讀得通：
 *    「{topic}這件事」→ 做奶茶這件事 ✓
 *    「{topic}的門檻」→ 做奶茶的門檻 ✓
 *    「{topic}裡面」→ 做奶茶裡面 ✓
 */
const FALLBACK_TOPIC = '做奶茶';

/**
 * 從主貼 caption 推導「主題短語」。
 *
 * 做法：從第一句裡挑出**可獨立成立的名詞片語**。
 *
 * ⚠️ 2026-12-28 修正（實測）：舊版是「取最後 6 個字」→ 會切出**破碎的中文**。
 *    實測三種真實的主貼開頭：
 *      「一壺的成本要算三件事 —— 你算過一杯的真實成本嗎？」
 *        → 舊版：「的真實成本嗎」→ 套進模板變成「**的**真實成本嗎這件事我學到的是」💥
 *      「冰室變茶餐廳，變的是名字還是客人？」
 *        → 舊版：「名字還是客人」→ 「名字還是客人這件事我後來想通」💥
 *      「你泡不出港式奶茶味，是茶葉的問題還是配方的問題？」
 *        → 舊版：「是配方的問題」→ 「是配方的問題這件事我學到的是」💥
 *
 *    問題根源：中文的主題通常**不在句尾**，而且句尾常常是問句的一部分。
 *
 * → 新做法：優先走「顯式主題清單」→ 認不出就用備用字樣（不硬湊）。
 *    （模板裡本來就有「這件事」這種銜接 → 備用字樣讀起來是通順的。）
 */

/** 從主貼第一句認出的「主題短語」→ 顯示用（乾淨、不帶問號） */
const TOPIC_PATTERNS: Array<{ re: RegExp; topic: string }> = [
  // ── 茶餐廳暗語篇（2026-12-29 新增）──────────────────────────────
  // ⚠️ 這批主貼的第一句是「XX 是……？」的句式，**通常不含「茶餐廳」**
  //    → 若沒有專屬規則，27 則主貼的自回覆全部落到備用「做奶茶」
  //    → 同主題＋同模板 = **文字完全相同** → 撞去重閘門（實測已有 6 則重複）
  //
  // → 所以暗語篇要在最前面先認，認出的主題短語要能接在
  //    「{topic}這件事／的門檻／裡面」三個位置都通順。
  // ⚠️ 必須排在「茶餐廳」通用規則之前（c-s29 第一句同時含「茶餐廳」）
  { re: /淨飲雙計/, topic: '淨飲雙計這條規矩' },
  { re: /茶走|啡走|華田走/, topic: '茶走這個做法' },
  { re: /鴛鴦/, topic: '鴛鴦這杯飲品' },
  { re: /靚仔|靚女/, topic: '靚仔靚女這兩個名' },
  { re: /加底|扣底/, topic: '加底扣底這件事' },
  { re: /打爛|炒底/, topic: '打爛炒底這件事' },
  { re: /走青/, topic: '走青這個習慣' },
  { re: /烘底|飛邊/, topic: '烘底飛邊這兩個字' },
  { re: /籮柚/, topic: '籮柚這個名' },
  { re: /制水/, topic: '制水這個暗語' },
  { re: /細蓉|大蓉/, topic: '細蓉這碗麵' },
  { re: /下火/, topic: '下火這碗粥' },
  { re: /走色|加色/, topic: '走色加色這組詞' },
  { re: /雙扣|孖扣/, topic: '雙扣孖扣這件事' },
  { re: /和尚跳海/, topic: '和尚跳海這杯飲品' },
  { re: /飛沙走奶|飛沙走石|齋啡/, topic: '飛沙走奶這句暗語' },
  { re: /生春|孖春|熟春|反春/, topic: '春字這組暗語' },
  { re: /攬住|咪嘔住|未嘔住|就黎嘔|宜家嘔|隊Q住/, topic: '攬住這組三明治' },
  { re: /兜亂/, topic: '兜亂這個動作' },
  { re: /爆轆|甩色/, topic: '爆轆甩色這組詞' },
  { re: /涼茶/, topic: '涼茶這個名' },
  { re: /敗家仔|敗家女/, topic: '敗家仔敗家女這對' },
  { re: /汪阿姐/, topic: '汪阿姐這個代號' },
  { re: /肥妹/, topic: '肥妹這個代號' },
  { re: /走糖|少甜|少田/, topic: '走糖少甜這組詞' },
  { re: /C0T|206/, topic: 'C0T這串代碼' },
  { re: /印度老舉|老舉皇后/, topic: '老舉這兩個名' },
  // ── 以下為原本的規則 ──────────────────────────────────────────
  // 明確提到「港式奶茶」→ 直接用
  { re: /港式奶茶/, topic: '港式奶茶' },
  // 提到「淡奶 / 鮮奶」
  { re: /淡奶|鮮奶/, topic: '奶茶的奶' },
  // 提到「拼配 / 拼茶」
  { re: /拼配|拼種茶|拼五種茶|拼茶/, topic: '拼配茶' },
  // 提到「成本 / 售價」
  { re: /成本|售價|賺是賠|算過/, topic: '一杯奶茶的成本' },
  // 提到「冰室」
  { re: /冰室/, topic: '冰室' },
  // 提到「茶餐廳」
  { re: /茶餐廳/, topic: '茶餐廳' },
  // 提到「絲襪奶茶」
  { re: /絲襪/, topic: '絲襪奶茶' },
  // 提到「煮茶機 / 煮茶」
  { re: /煮茶機|快煮|快速煮/, topic: '煮茶' },
  // 提到「海外 / 香港人」
  { re: /海外|香港人/, topic: '在海外想念港式奶茶' },
  // 提到「泡茶 / 沖泡」
  { re: /泡茶|沖泡|茶包/, topic: '泡茶' },
  // 提到「斯里蘭卡 / 產地」
  { re: /斯里蘭卡|產地|高山/, topic: '茶葉的產地' },
  // 提到「過年 / 新年」
  { re: /過年|新年|羊年|春節/, topic: '過年這杯茶' },
  // 提到「客人 / 茶餐廳經營」
  { re: /客人|老闆|經營|開店/, topic: '開店這件事' },
];



/**
 * 從主貼 caption 推導「主題短語」。
 *
 * @returns 主題短語（乾淨、可直接嵌入模板）；認不出回 FALLBACK_TOPIC
 */
export function deriveTopic(caption: string): string {
  const firstLine = (caption ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)[0];
  if (!firstLine) return FALLBACK_TOPIC;

  // ① 顯式主題清單（依出現順序，先命中先用）
  for (const { re, topic } of TOPIC_PATTERNS) {
    if (re.test(firstLine)) return topic;
  }

  // ② 認不出 → 用備用（不硬湊字 → 避免破碎中文）
  return FALLBACK_TOPIC;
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
