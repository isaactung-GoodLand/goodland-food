import { describe, it, expect } from "vitest";
import { deriveSpecs, MAX_SPECS } from "../src/lib/product-specs";

/**
 * 這是「對用戶顯示的文案」— 規則錯了就是對客戶說錯話。
 * 每一條都是實際發生過的 bug 或明確的產品決策。
 */
describe("deriveSpecs — 商品規格標籤推導", () => {
  it("數值規格原樣擷取,不用通稱(「1磅」不是「量販裝」)", () => {
    const specs = deriveSpecs("三點三 港式奶茶粉 1磅");
    expect(specs).toContain("1磅");
    expect(specs).not.toContain("量販裝");
  });

  it("只掛一個品類標籤,不重複衝突品類", () => {
    const specs = deriveSpecs("甘田 抺葉粉 綠茶粉 200g");
    // 抹茶粉 + 綠茶 會互相矛盾 — 只能擇一
    const categories = specs.filter((s) =>
      ["抹茶粉", "綠茶粉", "綠茶", "紅茶粉", "紅茶"].includes(s),
    );
    expect(categories.length).toBeLessThanOrEqual(1);
    expect(specs).toContain("抹茶粉");
  });

  it("煮茶機帶出 220V / 2600W", () => {
    const specs = deriveSpecs("三點三快速煮茶機 220V 2600W");
    expect(specs).toContain("煮茶機");
    expect(specs).toContain("220V");
    expect(specs).toContain("2600W");
  });

  it("數值單位正規化但數字不變", () => {
    expect(deriveSpecs("三點三拼配茶 250g")).toContain("250g");
    expect(deriveSpecs("淡奶 1000ml")).toContain("1000ml");
    expect(deriveSpecs("絲襪奶茶 6罐")).toContain("6罐");
  });

  it("最多 3 個標籤", () => {
    const specs = deriveSpecs("三點三快速煮茶機 220V 2600W 茶袋 12包");
    expect(specs.length).toBeLessThanOrEqual(MAX_SPECS);
  });

  it("不產生重複標籤", () => {
    const specs = deriveSpecs("綠茶 綠茶 綠茶 綠茶");
    expect(new Set(specs).size).toBe(specs.length);
  });

  it("無法推導時回傳空陣列而不是猜測", () => {
    expect(deriveSpecs("")).toEqual([]);
    expect(deriveSpecs("某某不存在的品項")).toEqual([]);
  });

  it("淡奶 / 港式奶茶 / 拼配茶 分類正確", () => {
    expect(deriveSpecs("香港鮮奶")).toContain("淡奶");
    expect(deriveSpecs("港式絲襪奶茶")).toContain("港式奶茶");
    expect(deriveSpecs("三點三斯里蘭卡拼配茶")).toContain("拼配茶");
  });
});
