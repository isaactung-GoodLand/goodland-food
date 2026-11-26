'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

/** 詳細清單中的單筆店家 */
interface LeadItem {
  id: number;
  name: string;
  district: string | null;
  address: string | null;
  phone: string | null;
  rating: number | null;
  verified_status: string | null;
  has_hongkong_milk_tea: boolean | null;
  gmaps_url: string | null;
  facebook: string | null;
  line: string | null;
  instagram: string | null;
  priority: number | null;
  contacted: boolean;
  last_status: string | null;
  last_notes: string | null;
}

interface LeadsResponse {
  ok: boolean;
  city: string;
  district: string | null;
  total: number;
  contacted: number;
  uncontacted: number;
  rated: number;
  avgRating: number | null;
  byDistrict: Record<string, LeadItem[]>;
}

/** 詳細清單的排序方式 */
type LeadSort = 'rating' | 'uncontacted' | 'name';

type FilterType = 'all' | 'rating4.5' | 'rating4.0' | 'uncontacted4.5';

const FILTERS: Record<FilterType, { label: string; params: string }> = {
  all: { label: '全部啟用店家', params: 'minRating=0&includeUnrated=true' },
  'rating4.5': { label: '評分 ≥ 4.5', params: 'minRating=4.5&includeUnrated=false' },
  'rating4.0': { label: '評分 ≥ 4.0', params: 'minRating=4.0&includeUnrated=false' },
  'uncontacted4.5': { label: '評分 ≥ 4.5 且未聯絡', params: 'minRating=4.5&includeUnrated=false&onlyUncontacted=true' },
};

// 離島座標遠, 單獨縮繪在右下角 inset
const OFFSHORE = ['澎湖縣', '金門縣', '連江縣'];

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
 * 標籤字級 — 依區塊的幾何大小決定, 不是依數值。
 *
 * 為什麼: 依數值算 (log2) 會讓「密集區的小縣市」字太小 ——
 * 例如嘉義市 27 家 vs 新北市 228 家, 數值差 8 倍, 但兩者在圖上
 * 佔的面積差距沒那麼大, 用數值縮字會讓密集區完全看不清。
 * 改用幾何寬度: 區塊越大字越大。
 *
 * 用 sqrt(minDim) 因為「面積」比「邊長」更接近視覺上的可容納字級,
 * 且 sqrt 會壓縮差異, 避免大縣市字大到糊掉整塊圖。
 */
function labelFontSize(bboxW: number, bboxH: number, isCounty: boolean): number {
  const minDim = Math.min(bboxW, bboxH);
  const k = isCounty ? 2.4 : 3.2;      // 係數 — 縣市層 vs 鄉鎮層基準不同
  const max = isCounty ? 20 : 15;
  const min = isCounty ? 11 : 8;
  return Math.max(min, Math.min(max, Math.round(k * Math.sqrt(minDim) * 10) / 10));
}

/** 估算標籤在 SVG 座標下的寬/高 (用於碰撞檢測) */
function estimateLabelBox(text: string, fontSize: number) {
  const w = text.length * fontSize * 0.62;
  const h = fontSize * 1.15;
  return { w, h };
}

/**
 * 標籤自動避讓 — 解決地理包含/相鄰造成的重疊。
 *
 * 硬編碼位移表有兩個問題:
 *   1. 字級一改 (自適應後), 原本的位移量就不對了
 *   2. 新增/移除縣市就要重算
 *
 * 這裡改成: 先依幾何算字級 → 估算每個標籤的盒子 → 迭代把重疊的
 * 標籤沿「離開對方」的方向推開。推不開的（小縣市被大縣市包住）
 * 則優先移動「字級較小」的標籤, 讓大字保持穩定好讀。
 */
function resolveLabelPositions(
  items: Array<{ id: string; cx: number; cy: number; text: string; fontSize: number; priority: number }>
): Record<string, { dx: number; dy: number }> {
  const result: Record<string, { dx: number; dy: number }> = {};
  const boxes = items.map((it) => {
    const { w, h } = estimateLabelBox(it.text, it.fontSize);
    return { ...it, w, h, dx: 0, dy: 0 };
  });

  const overlaps = (a: any, b: any) =>
    Math.abs(a.cx + a.dx - (b.cx + b.dx)) < (a.w + b.w) / 2 &&
    Math.abs(a.cy + a.dy - (b.cy + b.dy)) < (a.h + b.h) / 2;

  // 迭代 40 次, 每次把重疊的推開
  for (let iter = 0; iter < 40; iter++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (!overlaps(a, b)) continue;
        moved = true;
        // 位移量 = 需要分開的距離 + 一點緩衝
        const needX = (a.w + b.w) / 2 - Math.abs(a.cx + a.dx - (b.cx + b.dx)) + 1;
        const needY = (a.h + b.h) / 2 - Math.abs(a.cy + a.dy - (b.cy + b.dy)) + 1;
        // 沿較需要的那一軸分開; 方向取「誰的字級小誰讓」
        const mover = a.priority <= b.priority ? a : b;
        const other = mover === a ? b : a;
        if (needX >= needY) {
          const dir = mover.cx + mover.dx >= other.cx + other.dx ? 1 : -1;
          mover.dx += (dir * needX) / 2;
          // 同時稍微拉開垂直, 避免水平推到底仍重疊
          mover.dy += mover.cy + mover.dy >= other.cy + other.dy ? needY / 3 : -needY / 3;
        } else {
          const dir = mover.cy + mover.dy >= other.cy + other.dy ? 1 : -1;
          mover.dy += (dir * needY) / 2;
          mover.dx += mover.cx + mover.dx >= other.cx + other.dx ? needX / 3 : -needX / 3;
        }
      }
    }
    if (!moved) break;
  }

  for (const b of boxes) result[b.id] = { dx: b.dx, dy: b.dy };
  return result;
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
  // 詳細清單 — 點地圖數字後開啟
  const [leads, setLeads] = useState<LeadsResponse | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [leadSort, setLeadSort] = useState<LeadSort>('rating');
  // 地圖容器尺寸 — 用於 tooltip 邊界限制
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const [mapBox, setMapBox] = useState({ w: 800, h: 600 });
  // 縮放與平移 — 讓密集區可以放大看清楚
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef<{ x: number; y: number } | null>(null);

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

  /** 點地圖數字 → 載入該區的店家詳細清單 */
  const openLeads = useCallback(
    (city: string, district?: string) => {
      setLeadsLoading(true);
      setLeadsError(null);
      const qs = new URLSearchParams({ city });
      if (district) qs.set('district', district);
      fetch(`/admin/api/map-leads?${qs.toString()}`, { credentials: 'include' })
        .then((r) => {
          if (!r.ok) throw new Error(`伺服器回應 ${r.status}`);
          return r.json();
        })
        .then((data) => {
          if (data.ok) setLeads(data);
          else setLeadsError(data.error || 'API 回傳錯誤');
        })
        .catch((e) => setLeadsError(`無法載入店家清單：${e.message || '網路錯誤'}`))
        .finally(() => setLeadsLoading(false));
    },
    []
  );

  /** 關閉詳細清單 → 回到地圖 */
  const closeLeads = useCallback(() => {
    setLeads(null);
    setLeadsError(null);
  }, []);

  /** 從清單回到地圖: 若有 district 先返回縣市層, 否則留在原位 */
  const backToMap = useCallback(() => {
    if (leads?.district && selectedCounty) {
      setSelectedCounty(null); // 從區鄉鎮層退回縣市層
    }
    closeLeads();
  }, [leads, selectedCounty, closeLeads]);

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
  const baseViewBox = useMemo(() => {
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

  // 套用縮放與平移後的實際 viewBox
  const viewBox = useMemo(() => {
    const [x0, y0, w, h] = baseViewBox;
    const cx = x0 + w / 2 + pan.x;
    const cy = y0 + h / 2 + pan.y;
    const zw = w / zoom;
    const zh = h / zoom;
    return [cx - zw / 2, cy - zh / 2, zw, zh] as const;
  }, [baseViewBox, zoom, pan]);

  /** 縮放並把某個座標移到畫面中央 — 密集區放大用 */
  const zoomTo = useCallback(
    (svgX: number, svgY: number, newZoom: number) => {
      const [x0, y0, w, h] = baseViewBox;
      setZoom(newZoom);
      setPan({ x: svgX - (x0 + w / 2), y: svgY - (y0 + h / 2) });
    },
    [baseViewBox]
  );

  /** 重設縮放 */
  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  // 密集區快捷放大 — 北部 (台北/新北/桃園/基隆) 與西部平原
  const DENSE_AREAS: Array<{ label: string; box: [number, number, number, number]; z: number }> = [
    { label: '北部密集區', box: [280, 15, 130, 110], z: 3 },
    { label: '西部平原', box: [200, 200, 120, 110], z: 2.6 },
    { label: '台中市區', box: [270, 230, 90, 80], z: 3.2 },
    { label: '高雄都會', box: [190, 380, 80, 70], z: 3.2 },
  ];

  const offshoreShapes = TW_COUNTIES.filter((c) => OFFSHORE.includes(c.name));
  const mainShapes = TW_COUNTIES.filter((c) => !OFFSHORE.includes(c.name));

  // 縣市層標籤 — 幾何自適應字級 + 自動避讓
  const countyLabels = useMemo(() => {
    if (!stats) return {};
    const items = mainShapes
      .map((c) => {
        const n = stats.counties[c.name]?.potential ?? 0;
        if (n <= 0) return null;
        const bw = c.bbox[2] - c.bbox[0];
        const bh = c.bbox[3] - c.bbox[1];
        const fs = labelFontSize(bw, bh, true);
        return {
          id: c.name,
          cx: c.cx,
          cy: c.cy,
          text: String(n),
          fontSize: fs,
          // priority 越小越優先留下原位 (字級大的優先)
          priority: -fs,
        };
      })
      .filter(Boolean) as Array<{
      id: string;
      cx: number;
      cy: number;
      text: string;
      fontSize: number;
      priority: number;
    }>;
    return resolveLabelPositions(items);
  }, [stats, mainShapes]);

  // 鄉鎮層標籤 — 同樣邏輯
  const townLabels = useMemo(() => {
    if (!stats || !selectedCounty) return {};
    const items = townsOfCounty(selectedCounty)
      .map((town) => {
        const n = stats.counties[selectedCounty]?.districts[town.name]?.potential ?? 0;
        if (n <= 0) return null;
        const bw = town.bbox[2] - town.bbox[0];
        const bh = town.bbox[3] - town.bbox[1];
        const fs = labelFontSize(bw, bh, false);
        return {
          id: town.name,
          cx: town.cx,
          cy: town.cy,
          text: String(n),
          fontSize: fs,
          priority: -fs,
        };
      })
      .filter(Boolean) as Array<{
      id: string;
      cx: number;
      cy: number;
      text: string;
      fontSize: number;
      priority: number;
    }>;
    return resolveLabelPositions(items);
  }, [stats, selectedCounty]);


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
              {/* 縮放工具列 */}
              <div className="flex items-center gap-1.5 mb-2 flex-wrap">
                <button
                  onClick={() => setZoom((z) => Math.min(6, z * 1.3))}
                  className="w-8 h-8 rounded border border-ink-100 bg-white text-ink-700 hover:bg-cream-100 flex items-center justify-center text-lg leading-none"
                  title="放大"
                >
                  +
                </button>
                <button
                  onClick={() => setZoom((z) => Math.max(1, z / 1.3))}
                  className="w-8 h-8 rounded border border-ink-100 bg-white text-ink-700 hover:bg-cream-100 flex items-center justify-center text-lg leading-none"
                  title="縮小"
                >
                  −
                </button>
                <span className="text-xs text-ink-500 tabular-nums px-1">
                  {zoom.toFixed(1)}×
                </span>
                {zoom !== 1 && (
                  <button
                    onClick={resetZoom}
                    className="text-xs text-ink-500 hover:text-forest-700 underline px-1"
                  >
                    重設
                  </button>
                )}
                {/* 密集區快捷放大 */}
                <span className="text-xs text-ink-400 mx-1">|</span>
                {DENSE_AREAS.map((a) => (
                  <button
                    key={a.label}
                    onClick={() => zoomTo(a.box[0] + a.box[2] / 2, a.box[1] + a.box[3] / 2, a.z)}
                    className="text-xs px-2 py-1 rounded border border-ink-100 bg-white text-ink-600 hover:border-forest-500 hover:text-forest-700 transition-colors"
                  >
                    {a.label}
                  </button>
                ))}
              </div>

              {/* 限制地圖高度, 避免台灣長形地圖佔滿整頁需捲動 */}
              <div className="w-full max-h-[70vh] flex items-center justify-center">
              <svg
                viewBox={`${viewBox[0]} ${viewBox[1]} ${viewBox[2]} ${viewBox[3]}`}
                preserveAspectRatio="xMidYMid meet"
                className="w-full h-full max-h-[70vh] select-none"
                onMouseLeave={() => setHover(null)}
                onWheel={(e) => {
                  if (!selectedCounty) {
                    e.preventDefault();
                    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
                    setZoom((z) => Math.min(6, Math.max(1, z * factor)));
                  }
                }}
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
                            const bw = town.bbox[2] - town.bbox[0];
                            const bh = town.bbox[3] - town.bbox[1];
                            const toff = townLabels[town.name] ?? { dx: 0, dy: 0 };
                            return (
                            <text
                              x={town.cx + toff.dx}
                              y={town.cy + toff.dy}
                              textAnchor="middle"
                              dominantBaseline="central"
                              className="cursor-pointer hover:opacity-80 transition-opacity"
                              fontSize={labelFontSize(bw, bh, false)}
                              fontWeight={700}
                              fill={ls.fill}
                              stroke={ls.stroke}
                              strokeWidth={1.3}
                              paintOrder="stroke"
                              onClick={(e) => {
                                e.stopPropagation();
                                openLeads(selectedCounty!, town.name);
                              }}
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
                            const off = countyLabels[county.name] ?? { dx: 0, dy: 0 };
                            const bg = colorFor(n, maxCounty);
                            const ls = labelStyle(bg);
                            const bw = county.bbox[2] - county.bbox[0];
                            const bh = county.bbox[3] - county.bbox[1];
                            return (
                            <text
                              x={county.cx + off.dx}
                              y={county.cy + off.dy}
                              textAnchor="middle"
                              dominantBaseline="central"
                              className="cursor-pointer hover:opacity-80 transition-opacity"
                              fontSize={labelFontSize(bw, bh, true)}
                              fontWeight={700}
                              fill={ls.fill}
                              stroke={ls.stroke}
                              strokeWidth={1.6}
                              paintOrder="stroke"
                              onClick={(e) => {
                                e.stopPropagation();
                                openLeads(county.name);
                              }}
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
                                className="cursor-pointer hover:opacity-80 transition-opacity"
                                fontSize={11}
                                fontWeight={700}
                                fill={ls.fill}
                                stroke={ls.stroke}
                                strokeWidth={1.6}
                                paintOrder="stroke"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLeads(c.name);
                                }}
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
                <span className="block mt-1 text-ink-600">
                  點擊地圖上的數字可展開店家明細清單；點擊色塊則放大到區／鄉／鎮。
                </span>
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 詳細清單抽屜 — 點地圖數字後開啟 */}
      {(leads || leadsLoading || leadsError) && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={closeLeads}>
          <div
            className="bg-cream-50 w-full max-w-2xl h-full overflow-y-auto shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 面板標頭 */}
            <div className="sticky top-0 bg-white border-b border-ink-100 px-5 py-4 z-10">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <button
                    onClick={backToMap}
                    className="text-xs text-ink-500 hover:text-forest-700 transition-colors mb-1 inline-flex items-center gap-1"
                  >
                    ← 返回地圖
                  </button>
                  <h2 className="font-serif text-xl font-semibold text-ink-800">
                    {leads?.district ? `${leads.city} ${leads.district}` : leads?.city || '載入中'}
                  </h2>
                  {leads && (
                    <p className="text-xs text-ink-500 mt-0.5">
                      {leads.total} 家店家 · 未聯絡 {leads.uncontacted} 家 · 已聯絡 {leads.contacted} 家
                      {leads.avgRating !== null && ` · 平均評分 ${leads.avgRating}`}
                    </p>
                  )}
                </div>
                <button
                  onClick={closeLeads}
                  className="text-ink-400 hover:text-ink-700 text-xl leading-none px-1"
                  title="關閉"
                >
                  ×
                </button>
              </div>

              {/* 排序 */}
              {leads && (
                <div className="flex items-center gap-2 mt-3">
                  <span className="text-xs text-ink-500">排序</span>
                  {(
                    [
                      { k: 'rating', label: '評分高→低' },
                      { k: 'uncontacted', label: '未聯絡優先' },
                      { k: 'name', label: '名稱' },
                    ] as Array<{ k: LeadSort; label: string }>
                  ).map((o) => (
                    <button
                      key={o.k}
                      onClick={() => setLeadSort(o.k)}
                      className={`text-xs px-2 py-1 rounded border transition-colors ${
                        leadSort === o.k
                          ? 'bg-ink-800 text-white border-ink-800'
                          : 'bg-white text-ink-600 border-ink-100 hover:border-ink-300'
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 內容 */}
            <div className="flex-1 px-5 py-4">
              {leadsLoading && (
                <div className="text-sm text-ink-500 py-10 text-center">載入店家清單…</div>
              )}
              {leadsError && (
                <div className="text-sm text-red-600 py-10 text-center">
                  {leadsError}
                  <button
                    onClick={() => leads && openLeads(leads.city, leads.district || undefined)}
                    className="block mx-auto mt-3 text-xs text-ink-500 underline"
                  >
                    重新載入
                  </button>
                </div>
              )}
              {leads &&
                Object.entries(leads.byDistrict)
                  .sort((a, b) => b[1].length - a[1].length)
                  .map(([district, items]) => {
                    const sorted = [...items].sort((x, y) => {
                      if (leadSort === 'rating') {
                        if (x.rating === null && y.rating === null) return x.name.localeCompare(y.name, 'zh-TW');
                        if (x.rating === null) return 1;
                        if (y.rating === null) return -1;
                        return y.rating - x.rating;
                      }
                      if (leadSort === 'uncontacted') {
                        if (x.contacted !== y.contacted) return x.contacted ? 1 : -1;
                        return (y.rating ?? -1) - (x.rating ?? -1);
                      }
                      return x.name.localeCompare(y.name, 'zh-TW');
                    });
                    return (
                      <div key={district} className="mb-5">
                        <h3 className="text-xs font-semibold text-ink-700 mb-2 flex items-center gap-2">
                          {district}
                          <span className="text-ink-400 font-normal">{sorted.length} 家</span>
                        </h3>
                        <div className="space-y-1.5">
                          {sorted.map((it) => (
                            <div
                              key={it.id}
                              className="bg-white rounded border border-ink-100 px-3 py-2 hover:border-ink-300 transition-colors"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-sm font-medium text-ink-800 truncate">
                                      {it.name}
                                    </span>
                                    {it.rating !== null && (
                                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                        ★ {it.rating}
                                      </span>
                                    )}
                                    {it.contacted ? (
                                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                                        已聯絡
                                      </span>
                                    ) : (
                                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                                        未聯絡
                                      </span>
                                    )}
                                  </div>
                                  {it.address && (
                                    <div className="text-[11px] text-ink-500 mt-1 truncate">{it.address}</div>
                                  )}
                                  {it.phone && (
                                    <div className="text-[11px] text-ink-600 mt-0.5">
                                      ☎ {it.phone}
                                      <button
                                        onClick={() => navigator.clipboard?.writeText(it.phone!)}
                                        className="ml-2 text-[10px] text-ink-400 hover:text-forest-700 underline"
                                      >
                                        複製
                                      </button>
                                    </div>
                                  )}
                                  {it.last_notes && (
                                    <div className="text-[11px] text-ink-500 mt-1 line-clamp-2 bg-cream-100 rounded px-2 py-1">
                                      備註：{it.last_notes}
                                    </div>
                                  )}
                                </div>
                                <div className="flex flex-col gap-1 shrink-0">
                                  {it.gmaps_url && (
                                    <a
                                      href={it.gmaps_url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-[11px] text-forest-700 hover:underline"
                                    >
                                      地圖 ↗
                                    </a>
                                  )}
                                  {it.facebook && (
                                    <a
                                      href={it.facebook}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-[11px] text-forest-700 hover:underline"
                                    >
                                      FB ↗
                                    </a>
                                  )}
                                  {it.line && (
                                    <a
                                      href={it.line}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-[11px] text-forest-700 hover:underline"
                                    >
                                      LINE ↗
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
              {leads && leads.total === 0 && (
                <div className="text-sm text-ink-500 py-10 text-center">
                  這個區域沒有符合篩選條件的店家
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
