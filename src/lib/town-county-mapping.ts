// 縣市 ↔ 區鄉鎮 對應關係 — 從 tw-map-paths.ts 的 county 欄位推導
//
// ⚠️ 不要手寫對照表。taiwan-atlas 資料已含每個鄉鎮市區所屬縣市,
//    這裡只做索引, 避免兩份資料不同步。
//
// 產生方式: TW_TOWNS 每筆有 `county` 欄位 (縣市名) 與 `name` 欄位 (區鄉鎮名)

import { TW_TOWNS, type TwMapShape } from './tw-map-paths';

/**
 * 「臺 / 台」異體字正規化。
 *
 * ⚠️ 不能無腦 replace('臺','台') —— 官方地名裡真的有用「臺」的：
 *    臺東市、霧臺鄉、臺西鄉。所以要雙向都收。
 *
 * 做法: 建立 (正規化後的 town name → 原始 town name) 對照，
 *      查詢時兩邊都試一次。
 */
export function normalizeTwName(s: string): string {
  return s.replace(/臺/g, '台');
}

/** 所有區鄉鎮名 (原始 + 正規化後) */
const ALL_TOWN_NAMES = new Set<string>();
for (const t of TW_TOWNS) {
  ALL_TOWN_NAMES.add(t.name);
  ALL_TOWN_NAMES.add(normalizeTwName(t.name));
}

/** 區鄉鎮名 → 縣市名 (同時收錄原始與正規化名) */
export const TOWN_TO_COUNTY: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const t of TW_TOWNS) {
    if (!t.county) continue;
    map[t.name] = t.county;
    const n = normalizeTwName(t.name);
    if (n !== t.name) map[n] = t.county;
    // 縣市名也做正規化映射
    const cn = normalizeTwName(t.county);
    if (cn !== t.county && !map[cn]) map[cn] = cn;
  }
  return map;
})();

/** 縣市名 → 該縣市所有區鄉鎮名集合 (原始 + 正規化) */
export const COUNTY_TO_TOWNS: Record<string, Set<string>> = (() => {
  const map: Record<string, Set<string>> = {};
  for (const t of TW_TOWNS) {
    if (!t.county) continue;
    for (const ck of [t.county, normalizeTwName(t.county)]) {
      if (!map[ck]) map[ck] = new Set<string>();
      map[ck].add(t.name);
      map[ck].add(normalizeTwName(t.name));
    }
  }
  return map;
})();

/** 22 縣市名清單 (正規化後, 用「台」) */
export const TW_COUNTY_NAMES: string[] = Array.from(
  new Set(
    TW_TOWNS.map((t) => t.county)
      .filter((c): c is string => !!c)
      .map(normalizeTwName)
  )
).sort();

/** 判斷某個 (縣市, 區鄉鎮) 組合是否合法 (台/臺 皆可) */
export function isValidTown(county: string, town: string): boolean {
  return COUNTY_TO_TOWNS[normalizeTwName(county)]?.has(town) === true ||
         COUNTY_TO_TOWNS[normalizeTwName(county)]?.has(normalizeTwName(town)) === true;
}

/** 取得某縣市的所有區鄉鎮 shape (供 zoom 用) */
export function townsOfCounty(county: string): TwMapShape[] {
  const c = normalizeTwName(county);
  return TW_TOWNS.filter((t) => normalizeTwName(t.county || '') === c);
}

/** 取得某縣市所有區鄉鎮的合併 bbox */
export function countyTownsBBox(county: string): [number, number, number, number] | null {
  const shapes = townsOfCounty(county);
  if (shapes.length === 0) return null;
  return [
    Math.min(...shapes.map((s) => s.bbox[0])),
    Math.min(...shapes.map((s) => s.bbox[1])),
    Math.max(...shapes.map((s) => s.bbox[2])),
    Math.max(...shapes.map((s) => s.bbox[3])),
  ];
}
