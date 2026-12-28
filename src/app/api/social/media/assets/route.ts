/**
 * 素材庫 API — 列出已上傳的圖片
 *
 * 路由：GET /api/social/media/assets
 *
 * ⭐ 2026-12-27 Isaac：「上傳過的圖片可以對應就拿出來用」
 *
 * 回傳兩種來源（合成一份清單）：
 *   1. **素材庫**（social_media_assets，bytea）→ runtime 可寫、永久存在
 *      公開網址 = /api/social/media/<id>（用 id 不用檔名 → 無路徑穿越風險）
 *   2. **靜態素材**（public/threads/）→ build-time 產生，部署時會帶上去
 *      公開網址 = /threads/<檔名>
 *
 * → 審核台用這份清單讓 Isaac 直接選既有圖片當配圖，不用每次都重新上傳。
 */

import { NextRequest } from 'next/server';
import { pool } from '@/lib/db';
import { isAdminAuthorized } from '@/lib/social/publish-auth';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BASE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://goodland-food.vercel.app';

/** 靜態素材目錄（public/threads/） */
const STATIC_DIR = join(process.cwd(), 'public', 'threads');
const IMAGE_EXT = /\.(jpe?g|png|webp|gif)$/i;

/** 列出靜態素材（public/threads/） */
function listStaticAssets(): Array<{
  id: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  url: string;
  source: 'static';
}> {
  if (!existsSync(STATIC_DIR)) return [];
  let names: string[] = [];
  try {
    names = readdirSync(STATIC_DIR);
  } catch {
    return [];
  }
  return names
    .filter((n) => IMAGE_EXT.test(n))
    .map((n) => ({
      id: -1, // ← 靜態素材沒有 DB id
      filename: n,
      mime_type: n.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
      size_bytes: 0,
      url: `${BASE}/threads/${n}`,
      source: 'static' as const,
    }));
}

export async function GET(request: NextRequest) {
  if (!(await isAdminAuthorized(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const limit = Math.min(
    Number(request.nextUrl.searchParams.get('limit') ?? 100),
    200
  );

  try {
    const { rows } = await pool.query(
      `SELECT id, filename, mime_type, size_bytes, created_at
         FROM social_media_assets
        WHERE disabled_at IS NULL
        ORDER BY created_at DESC, id DESC
        LIMIT $1`,
      [limit]
    );

    const dbAssets = rows.map((r) => ({
      id: Number(r.id),
      filename: String(r.filename),
      mime_type: String(r.mime_type),
      size_bytes: Number(r.size_bytes),
      url: `${BASE}/api/social/media/${r.id}`,
      source: 'library' as const,
      created_at: new Date(r.created_at).toISOString(),
    }));

    const staticAssets = listStaticAssets();

    return Response.json({
      ok: true,
      assets: [...dbAssets, ...staticAssets],
      counts: {
        library: dbAssets.length,
        static: staticAssets.length,
      },
    });
  } catch (e) {
    console.error(`[social/media/assets] 失敗: ${String(e)}`);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
