import { pool } from '@/lib/db';
import {
  TW_COUNTY_NAMES,
  isValidTown,
  normalizeTwName,
} from '@/lib/town-county-mapping';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const minRating = parseFloat(searchParams.get('minRating') || '0');
  const includeUnrated = searchParams.get('includeUnrated') !== 'false';
  const onlyUncontacted = searchParams.get('onlyUncontacted') === 'true';

  let query = `
    SELECT id, name, city, district, rating, has_hongkong_milk_tea, verified_status
    FROM restaurants
    WHERE disabled_at IS NULL
  `;
  const params: any[] = [];

  // Filter: Rating
  if (minRating > 0) {
    query += ` AND (rating >= $${params.length + 1}${includeUnrated ? ' OR rating IS NULL' : ''})`;
    params.push(minRating);
  } else if (!includeUnrated) {
    query += ` AND rating IS NOT NULL`;
  }

  // Filter: Uncontacted
  if (onlyUncontacted) {
    query += ` AND id NOT IN (
      SELECT restaurant_id
      FROM contact_logs
      WHERE status IN ('contacted', 'rejected', 'converted', 'suspended')
         OR (notes IS NOT NULL AND notes != '')
    )`;
  }

  const result = await pool.query(query, params);
  const restaurants = result.rows;

  // Aggregation
  const totals = {
    all: restaurants.length,
    potential: 0,
    rated: 0,
    sumRating: 0,
    byRatingBand: { 'gte4.8': 0, 'gte4.5': 0, 'gte4.0': 0, 'gte3.5': 0, 'lt3.5': 0 },
  };

  const counties: Record<string, any> = {};
  const unmatched: any = { missingCity: 0, missingDistrict: 0, unknownCity: 0, unknownDistrict: 0, samples: [] };

  const validCounties = new Set(TW_COUNTY_NAMES);

  restaurants.forEach(r => {
    // Normalize city (臺/台 異體字)
    const city = normalizeTwName((r.city || '').trim());
    const district = (r.district || '').trim();

    // Potential Customer Definition
    const isNotPotential = (r.has_hongkong_milk_tea === false && r.verified_status === 'verified');
    if (!isNotPotential) totals.potential++;

    if (r.rating !== null) {
      totals.rated++;
      totals.sumRating += r.rating;
      // 累計式分桶 (各區間獨立累計, 不是互斥) — 數字可直接相加比較
      if (r.rating >= 4.8) totals.byRatingBand['gte4.8']++;
      if (r.rating >= 4.5) totals.byRatingBand['gte4.5']++;
      if (r.rating >= 4.0) totals.byRatingBand['gte4.0']++;
      if (r.rating >= 3.5) totals.byRatingBand['gte3.5']++;
      if (r.rating < 3.5) totals.byRatingBand['lt3.5']++;
    }

    // Geog Mapping
    const cityOk = !!city && validCounties.has(city);
    const townOk = cityOk && isValidTown(city, district);

    if (!r.city) unmatched.missingCity++;
    else if (!r.district) unmatched.missingDistrict++;
    else if (!cityOk) unmatched.unknownCity++;
    else if (!townOk) unmatched.unknownDistrict++;

    if (townOk) {
      if (!counties[city]) {
        counties[city] = { name: city, total: 0, potential: 0, withRating: 0, sumRating: 0, unrated: 0, districts: {} };
      }
      const c = counties[city];
      c.total++;
      if (!isNotPotential) c.potential++;
      if (r.rating !== null) { c.withRating++; c.sumRating += r.rating; } else c.unrated++;

      if (!c.districts[district]) {
        c.districts[district] = { name: district, total: 0, potential: 0, withRating: 0, sumRating: 0, unrated: 0 };
      }
      const d = c.districts[district];
      d.total++;
      if (!isNotPotential) d.potential++;
      if (r.rating !== null) { d.withRating++; d.sumRating += r.rating; } else d.unrated++;
    }

    if (unmatched.samples.length < 20 && (!r.city || !r.district || !cityOk || !townOk)) {
      unmatched.samples.push({ id: r.id, name: r.name, city, district });
    }
  });

  // Finalize averages
  Object.values(counties).forEach((c: any) => {
      c.avgRating = c.withRating > 0 ? parseFloat((c.sumRating / c.withRating).toFixed(2)) : null;
      delete c.sumRating;
      Object.values(c.districts).forEach((d: any) => {
          d.avgRating = d.withRating > 0 ? parseFloat((d.sumRating / d.withRating).toFixed(2)) : null;
          delete d.sumRating;
      });
  });

  return Response.json({
    ok: true,
    generated_at: new Date().toISOString(),
    params: { minRating, includeUnrated, onlyUncontacted },
    totals: { ...totals, avgRating: totals.rated > 0 ? parseFloat((totals.sumRating / totals.rated).toFixed(2)) : null },
    counties,
    unmatched
  });
}
