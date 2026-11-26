import { pool } from '@/lib/db';
import { normalizeTwName } from '@/lib/town-county-mapping';

export const dynamic = 'force-dynamic';

/**
 * GET /admin/api/map-leads
 *   ?city=台北市&district=中正區
 *
 * 回傳指定縣市 (或區鄉鎮) 的店家明細, 供地圖數字點擊後列出清單。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const city = (searchParams.get('city') || '').trim();
  const district = (searchParams.get('district') || '').trim();

  if (!city) {
    return Response.json({ ok: false, error: '缺少 city 參數' }, { status: 400 });
  }

  // city/district 有「臺/台」異體字差異 → 用 replace 比對, 避免 "臺北市" 撈不到
  const params: any[] = [city.replace(/臺/g, '台')];
  let query = `
    SELECT r.id, r.name, r.city, r.district, r.address, r.phone,
           r.rating, r.verified_status, r.has_hongkong_milk_tea,
           r.gmaps_url, r.facebook, r.line, r.instagram,
           r.priority,
           EXISTS (
             SELECT 1 FROM contact_logs l
             WHERE l.restaurant_id = r.id
               AND (l.status IN ('contacted','rejected','converted','suspended')
                    OR (l.notes IS NOT NULL AND l.notes != ''))
           ) AS contacted,
           (SELECT l.status FROM contact_logs l
            WHERE l.restaurant_id = r.id
            ORDER BY l.contact_date DESC NULLS LAST, l.created_at DESC NULLS LAST
            LIMIT 1) AS last_status,
           (SELECT l.notes FROM contact_logs l
            WHERE l.restaurant_id = r.id
            ORDER BY l.contact_date DESC NULLS LAST, l.created_at DESC NULLS LAST
            LIMIT 1) AS last_notes
    FROM restaurants r
    WHERE r.disabled_at IS NULL
      AND replace(r.city, '臺', '台') = $1
  `;
  if (district) {
    params.push(district.replace(/臺/g, '台'));
    query += ` AND replace(r.district, '臺', '台') = $${params.length}`;
  }

  // 排序: 有評分優先 (高→低), 其次未聯絡優先, 再依 id
  query += `
    ORDER BY
      (r.rating IS NULL) ASC,
      r.rating DESC NULLS LAST,
      contacted ASC,
      r.id ASC
  `;

  const result = await pool.query(query, params);
  const rows = result.rows;

  // 依區鄉鎮分組 (給 UI 分區顯示)
  const byDistrict: Record<string, any[]> = {};
  for (const r of rows) {
    const d = r.district || '未分區';
    if (!byDistrict[d]) byDistrict[d] = [];
    byDistrict[d].push({
      id: r.id,
      name: r.name,
      district: r.district,
      address: r.address,
      phone: r.phone,
      rating: r.rating,
      verified_status: r.verified_status,
      has_hongkong_milk_tea: r.has_hongkong_milk_tea,
      gmaps_url: r.gmaps_url,
      facebook: r.facebook,
      line: r.line,
      instagram: r.instagram,
      priority: r.priority,
      contacted: r.contacted,
      last_status: r.last_status,
      last_notes: r.last_notes,
    });
  }

  const contactedCount = rows.filter((r) => r.contacted).length;

  return Response.json({
    ok: true,
    city: normalizeTwName(city),
    district: district || null,
    total: rows.length,
    contacted: contactedCount,
    uncontacted: rows.length - contactedCount,
    rated: rows.filter((r) => r.rating !== null).length,
    avgRating:
      rows.filter((r) => r.rating !== null).length > 0
        ? parseFloat(
            (
              rows.filter((r) => r.rating !== null).reduce((s, r) => s + r.rating, 0) /
              rows.filter((r) => r.rating !== null).length
            ).toFixed(2)
          )
        : null,
    byDistrict,
  });
}
