'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { TW_VIEW_BOX, TW_COUNTIES } from '@/lib/tw-map-paths';
import { townsOfCounty, countyTownsBBox } from '@/lib/town-county-mapping';

interface DistrictNode {
  name: string;
  total: number;
  potential: number;
  withRating: number;
  avgRating: number | null;
  unrated: number;
}

interface CountyNode {
  name: string;
  total: number;
  potential: number;
  withRating: number;
  avgRating: number | null;
  unrated: number;
  districts: Record<string, DistrictNode>;
}

interface StatsResponse {
  ok: boolean;
  generated_at: string;
  totals: {
    all: number;
    potential: number;
    rated: number;
    avgRating: number | null;
    byRatingBand: Record<string, number>;
  };
  counties: Record<string, CountyNode>;
  unmatched: {
    missingCity: number;
    missingDistrict: number;
    unknownCity: number;
    unknownDistrict: number;
    samples: Array<{ id: number; name: string; city: string; district: string }>;
  };
}

type FilterType = 'all' | 'rating4.5' | 'rating4.0' | 'uncontacted4.5';

const FILTERS: Record<FilterType, { label: string; params: string }> = {
  all: { label: '全部啟用店家', params: 'minRating=0&includeUnrated=true' },
  'rating4.5': { label: '評分 ≥ 4.5', params: 'minRating=4.5&includeUnrated=false' },
  'rating4.0': { label: '評分 ≥ 4.0', params: 'minRating=4.0&includeUnrated=false' },
  'uncontacted4.5': { label: '評分 ≥ 4.5 且未聯絡', params: 'minRating=4.5&includeUnrated=false&onlyUncontacted=true' },
};

// 離島座標遠, 單獨縮繪在右下角 inset
const OFFSHORE = ['澎湖縣', '金門縣', '連江縣'];

// 縣市標籤位移 (SVG 單位) — 解決地理包含/相鄰造成的重疊
// 台北市被新北市包住 → 台北往上偏; 嘉義市在嘉義縣內 (兩者重心幾乎重合) → 嘉義市大幅往下偏
const COUNTY_LABEL_OFFSET: Record<string, { dx: number; dy: number }> = {
  '台北市': { dx: 0, dy: -10 },
  '嘉義市': { dx: -6, dy: -8 },
};

function colorFor(val: number, max: number): string {
  if (val <= 0) return '#E8E4DA';
  const t = Math.min(1, val / max);
  // cream → forest green 漸層 (品牌色系)
  const stops: Array<[number, number, number]> = [
    [232, 228, 218],
    [200, 214, 196],
    [150, 180, 152],
    [96, 140, 104],
    [52, 105, 68],
    [30, 78, 48],
  ];
  const pos = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(pos));
  const f = pos - i;
  const c = stops[i];
  const d = stops[i + 1];
  return `rgb(${Math.round(c[0] + (d[0] - c[0]) * f)},${Math.round(c[1] + (d[1] - c[1]) * f)},${Math.round(c[2] + (d[2] - c[2]) * f)})`;
}

/**
 * 標籤字色 — 深色字 + 亮色描邊 (paintOrder=stroke, 描邊只 0.9 unit ≈ 2px)。
 *
 * 為什麼不用「依亮度選白字或深字」: 綠色漸層中段 (rgb(77,124,88) 附近)
 * 對白字只有 2.1:1, 對深字只有 2.2:1 — 兩種單色都過不了門檻,
 * 因為這個亮度區間剛好卡在白與深的中間 (perceived luminance ≈ 0.2)。
 *
 * 解法是讓字不依賴填色對比: 深色字芯 + 亮色外框。
 * 視覺上字變成「深字鑲在亮框中」, 亮框提供輪廓, 深字在框內對比 ~13:1。
 */
function labelStyle(_bg: string): { fill: string; stroke: string } {
  return { fill: '#16351F', stroke: '#FBF8F3' };
}

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="bg-white rounded border border-ink-100 px-4 py-3">
      <div className="text-xs text-ink-500">{label}</div>
      <div className="text-2xl font-serif font-semibold text-ink-800 leading-tight">{value}</div>
      {sub && <div className="text-xs text-ink-500 mt-0.5">{sub}</div>}
    </div>
  );
}

export default function MapDashboardPage() {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterType>('all');
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedCounty, setSelectedCounty] = useState<string | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  // 地圖容器尺寸 — 用於 tooltip 邊界限制
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const [mapBox, setMapBox] = useState({ w: 800, h: 600 });

  useEffect(() => {
    const el = mapBoxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setMapBox({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setMapBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [stats, selectedCounty]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetch(`/admin/api/map-stats?${FILTERS[filter].params}`, { credentials: 'include' })
      .then((r) => {
        if (!r.ok) throw new Error(`伺服器回應 ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data.ok) setStats(data);
        else setError(data.error || 'API 回傳錯誤');
      })
      .catch((e) => setError(`無法載入地圖資料：${e.message || '網路錯誤'}`))
      .finally(() => setLoading(false));
  }, [filter, reloadKey]);

  const countyList = useMemo(() => {
    if (!stats) return [];
    return Object.values(stats.counties).sort((a, b) => b.potential - a.potential);
  }, [stats]);

  const maxCounty = useMemo(() => countyList[0]?.potential ?? 1, [countyList]);
  const maxTown = useMemo(() => {
    if (!stats || !selectedCounty) return 1;
    const ds = Object.values(stats.counties[selectedCounty]?.districts ?? {});
    return Math.max(...ds.map((d) => d.potential), 1);
  }, [stats, selectedCounty]);

  // 主視圖 bbox: 縣市層用台灣本島, 鄉鎮層用選中縣市的範圍
  const viewBox = useMemo(() => {
    if (selectedCounty) {
      const bb = countyTownsBBox(selectedCounty);
      if (bb) {
        const [x0, y0, x1, y1] = bb;
        const pad = Math.max(x1 - x0, y1 - y0) * 0.06;
        return [x0 - pad, y0 - pad, x1 - x0 + pad * 2, y1 - y0 + pad * 2] as const;
      }
    }
    return TW_VIEW_BOX;
  }, [selectedCounty]);

  const offshoreShapes = TW_COUNTIES.filter((c) => OFFSHORE.includes(c.name));
  const mainShapes = TW_COUNTIES.filter((c) => !OFFSHORE.includes(c.name));

  // 離島 inset 的 viewBox — 澎湖在西南遠處, 與金門/連江分開畫才不會變長條
  const offshoreBox = useMemo(() => {
    const mk = (names: string[]) => {
      const shapes = TW_COUNTIES.filter((c) => names.includes(c.name));
      if (shapes.length === 0) return null;
      const x0 = Math.min(...shapes.map((c) => c.bbox[0]));
      const y0 = Math.min(...shapes.map((c) => c.bbox[1]));
      const x1 = Math.max(...shapes.map((c) => c.bbox[2]));
      const y1 = Math.max(...shapes.map((c) => c.bbox[3]));
      const pad = Math.max(x1 - x0, y1 - y0) * 0.08;
      return [x0 - pad, y0 - pad, x1 - x0 + pad * 2, y1 - y0 + pad * 2] as const;
    };
    return {
      north: mk(['金門縣', '連江縣']),
      west: mk(['澎湖縣']),
    };
  }, []);

  if (loading && !stats) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-cream-50">
        <div className="text-ink-500">載入地圖資料…</div>
      </div>
    );
  }
  if (error || !stats) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-cream-50">
        <div className="text-center">
          <div className="text-red-600 mb-3">{error || '資料載入失敗'}</div>
          <button
            onClick={() => setReloadKey((k) => k + 1)}
            className="text-sm text-ink-500 underline hover:text-ink-800"
          >
            重新載入
          </button>
        </div>
      </div>
    );
  }

  const t = stats.totals;

  return (
    <div className="min-h-screen bg-cream-50 p-6 pb-24">
      <div className="max-w-7xl mx-auto">
        {/* 標題 */}
        <div className="mb-6">
          <Link
            href="/admin"
            className="text-ink-500 hover:text-forest-700 transition-colors text-sm flex items-center gap-1 mb-2"
          >
            ← 返回 CRM 後台
          </Link>
          <div className="flex items-baseline justify-between flex-wrap gap-2">
            <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink-800">
              台灣潛在客人地圖
            </h1>
            <div className="text-xs text-ink-500">
              更新於 {new Date(stats.generated_at).toLocaleString('zh-TW')}
            </div>
          </div>
        </div>

        {/* 篩選 */}
        <div className="bg-white rounded border border-ink-100 px-4 py-3 mb-5 flex flex-wrap items-center gap-3">
          <label className="text-xs text-ink-500">潛在客人定義</label>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as FilterType)}
            className="border border-ink-100 rounded px-2 py-1.5 text-sm bg-white"
          >
            {Object.entries(FILTERS).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>
          {selectedCounty && (
            <button
              onClick={() => setSelectedCounty(null)}
              className="ml-auto text-sm px-3 py-1.5 rounded bg-ink-800 text-white hover:bg-ink-700 transition-colors"
            >
              ← 返回台灣全景
            </button>
          )}
        </div>

        {/* 統計卡 */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 mb-5">
          <StatCard label="潛在客人" value={t.potential} sub={`共 ${t.all} 家啟用中店家`} />
          <StatCard label="有評分" value={t.rated} sub={t.avgRating !== null ? `平均 ${t.avgRating} 分` : '—'} />
          <StatCard label="評分 ≥ 4.8" value={t.byRatingBand['gte4.8'] ?? 0} />
          <StatCard label="評分 ≥ 4.5" value={t.byRatingBand['gte4.5'] ?? 0} />
          <StatCard label="涵蓋縣市" value={Object.keys(stats.counties).length} sub="共 22 縣市" />
        </div>

        <div className="grid lg:grid-cols-[1fr_260px] gap-5">
          {/* 地圖 */}
          <div className="bg-white rounded border border-ink-100 p-4">
            {selectedCounty ? (
              <div className="mb-3">
                <h2 className="font-serif text-xl font-semibold text-ink-800">
                  {selectedCounty}
                </h2>
                <p className="text-xs text-ink-500">
                  潛在客人 {stats.counties[selectedCounty]?.potential ?? 0} 家 ·
                  區鄉鎮 {Object.keys(stats.counties[selectedCounty]?.districts ?? {}).length} 個
                </p>
              </div>
            ) : (
              <div className="mb-3">
                <h2 className="font-serif text-xl font-semibold text-ink-800">全台縣市</h2>
                <p className="text-xs text-ink-500">點選縣市可放大到各區／鄉／鎮</p>
              </div>
            )}

            <div className="relative" ref={mapBoxRef}>
              {/* 限制地圖高度, 避免台灣長形地圖佔滿整頁需捲動 */}
              <div className="w-full max-h-[70vh] flex items-center justify-center">
              <svg
                viewBox={`${viewBox[0]} ${viewBox[1]} ${viewBox[2]} ${viewBox[3]}`}
                preserveAspectRatio="xMidYMid meet"
                className="w-full h-full max-h-[70vh] select-none"
                onMouseLeave={() => setHover(null)}
              >
                {selectedCounty
                  ? townsOfCounty(selectedCounty).map((town) => {
                      const d = stats.counties[selectedCounty]?.districts[town.name];
                      const n = d?.potential ?? 0;
                      return (
                        <g key={town.name}>
                          <path
                            d={town.path}
                            fill={colorFor(n, maxTown)}
                            stroke="#FBF8F3"
                            strokeWidth={1.3}
                            className="cursor-pointer hover:opacity-80 transition-opacity"
                            onMouseMove={(e) => {
                              const box = mapBoxRef.current?.getBoundingClientRect();
                              if (!box) return;
                              setHover({
                                x: e.clientX - box.left,
                                y: e.clientY - box.top,
                                lines: [
                                  town.name,
                                  `潛在客人 ${n} 家`,
                                  `店家總數 ${d?.total ?? 0} 家`,
                                  d?.avgRating != null ? `平均評分 ${d.avgRating}` : '無評分',
                                ],
                              });
                            }}
                          />
                          {n > 0 && (() => {
                            const bg = colorFor(n, maxTown);
                            const ls = labelStyle(bg);
                            return (
                            <text
                              x={town.cx}
                              y={town.cy}
                              textAnchor="middle"
                              dominantBaseline="central"
                              className="pointer-events-none"
                              fontSize={Math.max(7, Math.min(13, 4 + Math.log2(n + 1) * 2.4))}
                              fontWeight={700}
                              fill={ls.fill}
                              stroke={ls.stroke}
                              strokeWidth={1.3}
                              paintOrder="stroke"
                            >
                              {n}
                            </text>
                            );
                          })()}
                        </g>
                      );
                    })
                  : mainShapes.map((county) => {
                      const d = stats.counties[county.name];
                      const n = d?.potential ?? 0;
                      return (
                        <g key={county.name}>
                          <path
                            d={county.path}
                            fill={colorFor(n, maxCounty)}
                            stroke="#FBF8F3"
                            strokeWidth={1}
                            className="cursor-pointer hover:opacity-80 transition-opacity"
                            onClick={() => setSelectedCounty(county.name)}
                            onMouseMove={(e) => {
                              const box = mapBoxRef.current?.getBoundingClientRect();
                              if (!box) return;
                              setHover({
                                x: e.clientX - box.left,
                                y: e.clientY - box.top,
                                lines: [
                                  county.name,
                                  `潛在客人 ${n} 家`,
                                  `店家總數 ${d?.total ?? 0} 家`,
                                  d?.avgRating != null ? `平均評分 ${d.avgRating}` : '無評分',
                                ],
                              });
                            }}
                          />
                          {n > 0 && (() => {
                            const off = COUNTY_LABEL_OFFSET[county.name] ?? { dx: 0, dy: 0 };
                            const bg = colorFor(n, maxCounty);
                            const ls = labelStyle(bg);
                            return (
                            <text
                              x={county.cx + off.dx}
                              y={county.cy + off.dy}
                              textAnchor="middle"
                              dominantBaseline="central"
                              className="pointer-events-none"
                              fontSize={Math.max(8, Math.min(16, 5 + Math.log2(n + 1) * 2.6))}
                              fontWeight={700}
                              fill={ls.fill}
                              stroke={ls.stroke}
                              strokeWidth={1.6}
                              paintOrder="stroke"
                            >
                              {n}
                            </text>
                            );
                          })()}
                        </g>
                      );
                    })}
              </svg>
              </div>

              {/* 離島 inset — 金門/連江 (東北) 與澎湖 (西南) 分開畫 */}
              {!selectedCounty && offshoreShapes.length > 0 && (
                <>
                  {offshoreBox.north && (
                    <div className="absolute top-1 right-1 w-24 bg-white/95 rounded border border-ink-100 p-1 shadow-sm">
                      <svg
                        viewBox={`${offshoreBox.north[0]} ${offshoreBox.north[1]} ${offshoreBox.north[2]} ${offshoreBox.north[3]}`}
                        preserveAspectRatio="xMidYMid meet"
                        className="w-full h-auto"
                      >
                        {offshoreShapes.filter((c) => c.name !== '澎湖縣').map((c) => {
                          const d = stats.counties[c.name];
                          const n = d?.potential ?? 0;
                          return (
                            <g key={c.name}>
                              <path
                                d={c.path}
                                fill={colorFor(n, maxCounty)}
                                stroke="#FBF8F3"
                                strokeWidth={1}
                                className="cursor-pointer hover:opacity-80 transition-opacity"
                                onClick={() => setSelectedCounty(c.name)}
                              >
                                <title>{`${c.name}: ${n} 家`}</title>
                              </path>
                              {n > 0 && (() => {
                                const bg = colorFor(n, maxCounty);
                                const ls = labelStyle(bg);
                                return (
                                <text
                                  x={c.cx}
                                  y={c.cy}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  className="pointer-events-none"
                                  fontSize={11}
                                  fontWeight={700}
                                  fill={ls.fill}
                                  stroke={ls.stroke}
                                  strokeWidth={1.6}
                                  paintOrder="stroke"
                                >
                                  {n}
                                </text>
                                );
                              })()}
                            </g>
                          );
                        })}
                      </svg>
                      <div className="text-[10px] text-ink-500 text-center">金門・連江</div>
                    </div>
                  )}
                  {offshoreBox.west && (
                    <div className="absolute bottom-1 right-1 w-20 bg-white/95 rounded border border-ink-100 p-1 shadow-sm">
                      <svg
                        viewBox={`${offshoreBox.west[0]} ${offshoreBox.west[1]} ${offshoreBox.west[2]} ${offshoreBox.west[3]}`}
                        preserveAspectRatio="xMidYMid meet"
                        className="w-full h-auto"
                      >
                        {offshoreShapes.filter((c) => c.name === '澎湖縣').map((c) => {
                          const d = stats.counties[c.name];
                          const n = d?.potential ?? 0;
                          return (
                            <g key={c.name}>
                              <path
                                d={c.path}
                                fill={colorFor(n, maxCounty)}
                                stroke="#FBF8F3"
                                strokeWidth={1}
                                className="cursor-pointer hover:opacity-80 transition-opacity"
                                onClick={() => setSelectedCounty(c.name)}
                              >
                                <title>{`${c.name}: ${n} 家`}</title>
                              </path>
                            </g>
                          );
                        })}
                      </svg>
                      <div className="text-[10px] text-ink-500 text-center">澎湖</div>
                    </div>
                  )}
                </>
              )}

              {/* Tooltip — 座標相對容器, 需扣掉 SVG 偏移並限制不超出右/下邊界 */}
              {hover && (
                <div
                  className="absolute pointer-events-none bg-ink-900 text-cream-50 text-xs rounded px-2 py-1.5 shadow-lg whitespace-nowrap z-10"
                  style={{
                    left: Math.max(0, Math.min(hover.x + 12, mapBox.w - 150)),
                    top: Math.max(0, Math.min(hover.y - 10, mapBox.h - 80)),
                  }}
                >
                  {hover.lines.map((l, i) => (
                    <div key={i} className={i === 0 ? 'font-semibold mb-0.5' : 'opacity-80'}>
                      {l}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 圖例 */}
            <div className="mt-4 pt-3 border-t border-ink-100 flex items-center gap-3">
              <span className="text-xs text-ink-500">少</span>
              <div className="flex">
                {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => (
                  <div
                    key={f}
                    className="w-7 h-3"
                    style={{ background: colorFor(Math.ceil(f * maxCounty), maxCounty) }}
                  />
                ))}
              </div>
              <span className="text-xs text-ink-500">多（最多 {maxCounty} 家）</span>
            </div>
          </div>

          {/* 側欄 */}
          <div className="space-y-4">
            {/* 縣市排行 */}
            <div className="bg-white rounded border border-ink-100 p-4">
              <h3 className="text-sm font-semibold text-ink-800 mb-3">縣市排行</h3>
              <div className="space-y-1 max-h-[420px] overflow-y-auto pr-1">
                {countyList.map((c, i) => (
                  <button
                    key={c.name}
                    onClick={() => setSelectedCounty(c.name)}
                    className={`w-full flex items-center gap-2 text-xs px-2 py-1 rounded text-left transition-colors hover:bg-cream-100 ${
                      selectedCounty === c.name ? 'bg-cream-100' : ''
                    }`}
                  >
                    <span className="w-6 shrink-0 text-ink-500">
                      {i + 1}
                    </span>
                    <span className="flex-1 text-ink-800 truncate">{c.name}</span>
                    <span className="font-semibold text-ink-800">{c.potential}</span>
                    <span
                      className="w-16 h-1.5 rounded-full shrink-0"
                      style={{
                        background: colorFor(c.potential, maxCounty),
                      }}
                    />
                  </button>
                ))}
              </div>
            </div>

            {/* 資料品質警告 */}
            {(stats.unmatched.unknownDistrict > 0 || stats.unmatched.unknownCity > 0) && (
              <div className="bg-amber-50 border border-amber-200 rounded p-3">
                <h3 className="text-xs font-semibold text-amber-800 mb-1">資料品質提醒</h3>
                <p className="text-xs text-amber-700">
                  {stats.unmatched.unknownDistrict + stats.unmatched.unknownCity} 筆店家無法對應地圖行政區。
                </p>
                {stats.unmatched.samples.length > 0 && (
                  <ul className="mt-2 space-y-0.5">
                    {stats.unmatched.samples.slice(0, 5).map((s, i) => (
                      <li key={i} className="text-[11px] text-amber-700 truncate">
                        {s.name}（{s.city}/{s.district}）
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* 說明 */}
            <div className="bg-white rounded border border-ink-100 p-4">
              <h3 className="text-sm font-semibold text-ink-800 mb-2">潛在客人定義</h3>
              <p className="text-xs text-ink-500 leading-relaxed">
                圖上數字 = 符合篩選條件、且未被確認為「不賣港式奶茶」的店家。
                未確認販售的店家仍計入（避免誤殺）。
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
