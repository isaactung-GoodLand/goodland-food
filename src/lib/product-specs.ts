/**
 * 商品「規格要點」推導 — 從商品名抽出可展示的短標籤。
 *
 * 為什麼獨立成模組:這是「對用戶顯示的文案」,推導規則錯了就是對客戶說錯話,
 * 必須可測試。放在 page.tsx 裡就沒辦法寫回歸測試。
 *
 * 規則:
 *  1. 品類用「首個命中」決定,避免一個名稱同時掛多個互相衝突的品類標籤
 *     (例:「抺葉粉 綠茶粉」只標抹茶粉,不會再標一次綠茶)
 *  2. 數值規格原樣擷取(「1磅」就是 1磅),不用「量販裝」這種通稱 — 通稱會說謊
 *  3. 最多 3 個標籤
 */

/** 品類對應 — 順序即優先序,首個命中即採用。 */
const CATEGORY: ReadonlyArray<readonly [RegExp, string]> = [
  [/抹茶|抺葉/, "抹茶粉"],
  [/紅茶粉/, "紅茶粉"],
  [/綠茶粉/, "綠茶粉"],
  [/煮茶機/, "煮茶機"],
  [/淡奶|奶水|鮮奶/, "淡奶"],
  [/拼配|拼茶/, "拼配茶"],
  [/茉莉|苿莉/, "茉莉綠茶"],
  [/錫蘭/, "錫蘭紅茶"],
  [/檸檬|檸茶/, "檸檬茶"],
  [/鴛鴦/, "鴛鴦"],
  [/奶茶/, "港式奶茶"],
  [/綠茶/, "綠茶"],
  [/紅茶/, "紅茶"],
  [/茶袋|濾袋/, "茶袋"],
  [/茶包/, "茶包"],
];

/** 數值規格 — 原樣擷取商品名裡出現的規格數字。 */
const NUMERIC: ReadonlyArray<readonly [RegExp, string]> = [
  [/220V/i, "220V"],
  [/2600W/i, "2600W"],
  [/(\d+)\s*磅/, "$1磅"],
  [/(\d+)\s*(?:公克|克|kg|g)\b/i, "$1g"],
  [/(\d+)\s*(?:毫升|ml)\b/i, "$1ml"],
  [/(\d+)\s*罐/, "$1罐"],
  [/(\d+)\s*樽/, "$1樽"],
  [/(\d+)\s*包/, "$1包"],
];

export const MAX_SPECS = 3;

/**
 * 從商品名推導規格標籤。
 * @param name 商品完整名稱(含平台的促銷前綴)
 * @returns 最多 3 個標籤;無可推導內容時回傳空陣列
 */
export function deriveSpecs(name: string): string[] {
  const category = CATEGORY.find(([re]) => re.test(name))?.[1];

  const specs: string[] = [];
  if (category) specs.push(category);

  for (const [re, tpl] of NUMERIC) {
    if (specs.length >= MAX_SPECS) break;
    const m = name.match(re);
    if (m) {
      const value = tpl.replace("$1", m[1] ?? "");
      if (value && !specs.includes(value)) specs.push(value);
    }
  }
  return specs;
}
