"""把 taiwan-atlas TopoJSON 轉成前端可直接用的 SVG path 資料

輸出:
  /home/ihermes/gf-src/src/lib/tw-map-paths.ts  (TypeScript, 無外部相依)

做法: 自己解 TopoJSON (arcs + transform), 不用 d3/topojson 套件
      簡化: 每個 polygon 只保留外環, 丟掉洞 (對台灣地圖視覺影響極小)
      座標已是 mercatorTw 投影, 直接當 SVG 平面座標用
"""
import json

PKG = '/tmp/twatlas/package'


def load_topo(path):
    return json.load(open(path))


def decode_arcs(topology):
    """解出所有 arc 的座標點 (含 delta 累積 + transform 縮放)"""
    transform = topology.get('transform', {})
    sx = transform.get('scale', [1, 1])
    tx = transform.get('translate', [0, 0])

    arcs = []
    for arc in topology['arcs']:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append([x * sx[0] + tx[0], y * sx[1] + tx[1]])
        arcs.append(pts)
    return arcs


def arc_points(arcs, idx):
    """idx >= 0 → 前進; idx < 0 → 反向 (topojson 負數索引 = ~idx 反轉)"""
    if idx >= 0:
        return arcs[idx]
    return arcs[~idx][::-1]


def geom_to_rings(geom, arcs):
    """MultiPolygon / Polygon → list of rings (每個 ring 是 list of [x,y])"""
    rings = []
    if geom['type'] == 'Polygon':
        polys = [geom['arcs']]
    elif geom['type'] == 'MultiPolygon':
        polys = geom['arcs']
    else:
        return rings
    for poly in polys:
        for ring in poly:
            pts = []
            for a in ring:
                pts.extend(arc_points(arcs, a))
            if len(pts) >= 3:
                rings.append(pts)
    return rings


def ring_to_path(pts, precision=1):
    """ring → SVG path 'M x y L x y ... Z'"""
    d = []
    for i, (x, y) in enumerate(pts):
        d.append(f'{"M" if i == 0 else "L"}{x:.1f},{y:.1f}')
    d.append('Z')
    return ''.join(d)


def ring_bbox(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def ring_centroid(pts):
    """面積加權重心 (多邊形), fallback 平均值"""
    a = cx = cy = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        a += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if abs(a) < 1e-9:
        return sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    a *= 0.5
    return cx / (6 * a), cy / (6 * a)


def dp_simplify(pts, tol):
    """Douglas-Peucker 簡化 (iterative, 不會爆 stack)"""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        lo, hi = stack.pop()
        if hi <= lo + 1:
            continue
        x1, y1 = pts[lo]
        x2, y2 = pts[hi]
        dx, dy = x2 - x1, y2 - y1
        norm = (dx * dx + dy * dy) ** 0.5
        best, bestd = -1, -1.0
        for i in range(lo + 1, hi):
            px, py = pts[i]
            if norm == 0:
                dist = ((px - x1) ** 2 + (py - y1) ** 2) ** 0.5
            else:
                dist = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / norm
            if dist > bestd:
                bestd, best = dist, i
        if bestd > tol:
            keep[best] = True
            stack.append((lo, best))
            stack.append((best, hi))
    return [p for p, k in zip(pts, keep) if k]


def ring_to_path(pts, q=1):
    """ring → SVG path 'M x y L x y ... Z', 座標量化到小數 1 位"""
    d = []
    for i, (x, y) in enumerate(pts):
        d.append(f'{"M" if i == 0 else "L"}{round(x, q):g},{round(y, q):g}')
    d.append('Z')
    return ''.join(d)


def build(topo_file, object_name, prop_name, tol=1.5):
    topo = load_topo(f'{PKG}/{topo_file}')
    arcs = decode_arcs(topo)
    geoms = topo['objects'][object_name]['geometries']

    out = []
    all_x, all_y = [], []
    for g in geoms:
        props = g.get('properties', {})
        name = props.get(prop_name)
        if not name:
            continue
        rings = geom_to_rings(g, arcs)
        if not rings:
            continue
        # 只留最大環 (外環), 丟洞
        biggest = max(rings, key=lambda r: len(r))
        simplified = dp_simplify(biggest, tol)
        if len(simplified) < 3:
            simplified = biggest
        path = ring_to_path(simplified)
        cx, cy = ring_centroid(biggest)
        minx, miny, maxx, maxy = ring_bbox(biggest)
        res = {
            'name': name,
            'path': path,
            'cx': round(cx, 1),
            'cy': round(cy, 1),
            'bbox': [round(minx, 1), round(miny, 1), round(maxx, 1), round(maxy, 1)],
            'points': len(simplified),
        }
        if prop_name == 'TOWNNAME':
            res['county'] = props.get('COUNTYNAME')
        out.append(res)
        all_x += [minx, maxx]
        all_y += [miny, maxy]

    return out, (min(all_x), min(all_y), max(all_x), max(all_y))


counties, cbox = build('counties-mercator-10t.json', 'counties', 'COUNTYNAME')
towns, tbox = build('towns-mercator-10t.json', 'towns', 'TOWNNAME')

print(f'縣市 {len(counties)} 個, bbox={cbox}')
print(f'鄉鎮 {len(towns)} 個, bbox={tbox}')

# 島嶼 (澎湖/金門/連江) 座標遠, 會讓主島縮太小
# → 算主島 bbox (排除離島) 當 viewBox
main = [c for c in counties if c['name'] not in ('澎湖縣', '金門縣', '連江縣')]
mb = [min(c['bbox'][0] for c in main), min(c['bbox'][1] for c in main),
      max(c['bbox'][2] for c in main), max(c['bbox'][3] for c in main)]
print(f'主島 bbox = {mb}  (w={mb[2]-mb[0]:.0f} h={mb[3]-mb[1]:.0f})')

out = {
    'counties': counties,
    'towns': towns,
    'viewBox': [round(mb[0], 1), round(mb[1], 1), round(mb[2], 1), round(mb[3], 1)],
    'fullBox': [round(min(cbox[0], tbox[0]), 1), round(min(cbox[1], tbox[1]), 1),
                round(max(cbox[2], tbox[2]), 1), round(max(cbox[3], tbox[3]), 1)],
}

ts = '/home/ihermes/gf-src/src/lib/tw-map-paths.ts'
with open(ts, 'w') as f:
    f.write('// 台灣地圖 SVG 路徑資料 — 由內政部行政區界 (taiwan-atlas, MIT) 產生\n')
    f.write('// 自動產生, 請勿手改。重新產生: scripts/build-tw-map-paths.py\n')
    f.write('// 座標已是 mercatorTw 投影, 可直接當 SVG 平面座標\n\n')
    f.write('export interface TwMapShape {\n')
    f.write('  name: string;\n  path: string;\n  cx: number;\n  cy: number;\n')
    f.write('  bbox: [number, number, number, number];\n  points: number;\n  county?: string;\n}\n\n')
    f.write(f'export const TW_VIEW_BOX: [number, number, number, number] = {out["viewBox"]};\n')
    f.write(f'export const TW_FULL_BOX: [number, number, number, number] = {out["fullBox"]};\n\n')
    f.write(f'export const TW_COUNTIES: TwMapShape[] = {json.dumps(counties, ensure_ascii=False, indent=0)};\n\n')
    f.write(f'export const TW_TOWNS: TwMapShape[] = {json.dumps(towns, ensure_ascii=False, indent=0)};\n')

import os
print(f'\n→ {ts}  ({os.path.getsize(ts)/1024:.0f} KB)')
