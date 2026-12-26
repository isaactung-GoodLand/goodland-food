/**
 * 實測 Threads 的文字長度限制到底怎麼算。
 *
 * ⚠️ 安全性：只呼叫 `POST /{threads-user-id}/threads`（建立 media container），
 *    **不**呼叫 `threads_publish` → 不會有任何內容公開發布。
 *    未發布的 container 會自動過期。
 *
 * 為什麼要測：
 *    Meta 官方文件寫「Text posts are limited to 500 characters」，
 *    但只說明「emoji 按 UTF-8 bytes 算」，一般字元怎麼算沒講。
 *    → 官方上限 500；中文算 1 字還是 3 bytes，會差 3 倍。
 *
 * 用法：npx tsx scripts/probe-threads-text-limit.ts
 */
import { readFileSync, existsSync } from 'node:fs';

const SECRETS = '/home/ihermes/goodland-food/secrets/social.env';

function loadEnv(file: string) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim().replace(/^["']|["']$/g, '');
    if (v.startsWith('"')) v = JSON.parse(m[2].trim());
    process.env[m[1]] = v;
  }
}
loadEnv(SECRETS);

const USER_ID = process.env.THREADS_USER_ID;
const TOKEN = process.env.THREADS_ACCESS_TOKEN;

if (!USER_ID || !TOKEN) {
  console.error('缺少 THREADS_USER_ID / THREADS_ACCESS_TOKEN');
  process.exit(1);
}

// ⚠️ Threads API 的 host 是 graph.threads.com（不是 graph.facebook.com）
//    見 src/lib/social/publish-threads.ts
const API = 'https://graph.threads.com/v1.0';

interface CreateResult {
  ok: boolean;
  status: number;
  body: string;
}

/** 建立 media container（不發布）。 */
async function createContainer(text: string): Promise<CreateResult> {
  const res = await fetch(`${API}/${USER_ID}/threads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      media_type: 'TEXT',
      text,
      reply_to_id: process.env.THREADS_REPLY_TO_ID || undefined,
    }),
  });
  const body = await res.text();
  return { ok: res.ok, status: res.status, body };
}

function bytes(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}
function chars(s: string): number {
  return [...s].length;
}
/** grapheme 數（PlanVortex 說 Threads 用這個） */
function graphemes(s: string): number {
  const seg = new Intl.Segmenter('zh', { granularity: 'grapheme' });
  return [...seg.segment(s)].length;
}

async function main() {
  const cases: Array<{ label: string; text: string }> = [
    { label: '中文 500 字 (1500 bytes)', text: '茶'.repeat(500) },
    { label: '中文 501 字 (1503 bytes)', text: '茶'.repeat(501) },
    { label: 'ASCII 500 字 (500 bytes)', text: 'a'.repeat(500) },
    { label: 'ASCII 501 字 (501 bytes)', text: 'a'.repeat(501) },
    // ── emoji：官方說「counted as the number of UTF-8 bytes」──
    { label: 'emoji ×100 (400 bytes, 100 chars)', text: '😀'.repeat(100) },
    { label: 'emoji ×125 (500 bytes, 125 chars)', text: '😀'.repeat(125) },
    { label: 'emoji ×126 (504 bytes, 126 chars)', text: '😀'.repeat(126) },
    { label: 'emoji ×167 (668 bytes, 167 chars)', text: '😀'.repeat(167) },
    { label: 'emoji ×500 (2000 bytes, 500 chars)', text: '😀'.repeat(500) },
    { label: 'emoji ×501 (2004 bytes, 501 chars)', text: '😀'.repeat(501) },
    // ── 混排：中文 + emoji ──
    { label: '中文 300 + emoji 100', text: '茶'.repeat(300) + '😀'.repeat(100) },
    { label: '中文 450 + emoji 100', text: '茶'.repeat(450) + '😀'.repeat(100) },
    { label: '中文 500 + emoji 1', text: '茶'.repeat(500) + '😀' },
    { label: '中文 498 + emoji 1', text: '茶'.repeat(498) + '😀' },
    // ── 複合 emoji：ZWJ 序列 / 旗幟 / 變色 selector ──
    //    （每個都是多個 code point，但只有 1 個可見字形）
    { label: 'ZWJ 家庭 emoji ×250 (1500 bytes, 250 cp)', text: '👨‍👩‍👧'.repeat(250) },
    { label: 'ZWJ 家庭 emoji ×251', text: '👨‍👩‍👧'.repeat(251) },
    { label: '台灣旗幟 ×250 (2000 bytes, 250 cp)', text: '🇹🇼'.repeat(250) },
    { label: '台灣旗幟 ×251', text: '🇹🇼'.repeat(251) },
    { label: '紅心+變色 selector ×500', text: '❤️'.repeat(500) },
    { label: '紅心+變色 selector ×501', text: '❤️'.repeat(501) },
    { label: 'keycap 1️⃣ ×500', text: '1️⃣'.repeat(500) },
    { label: 'keycap 1️⃣ ×501', text: '1️⃣'.repeat(501) },
    // ── 決定性探針：grapheme 數 ≠ code point 數的案例 ──
    //
    // 背景（2026-12-26 查證）：
    //   官方文件：「Text posts are limited to 500 characters」+
    //           「Emojis are counted as the number of UTF-8 bytes」（互相矛盾）
    //   PlanVortex（2026-09-16，對真實 API 實測）結論：**Threads 用 graphemes**
    //           探針：400 × 🙂（400 graphemes / 800 UTF-16 / 1600 bytes）→ 發布成功
    //
    //   但我的實測與此不符：
    //     keycap 1️⃣ × 166 ✅ / × 167 ❌（498 cp / 501 cp，166 graphemes）
    //     ZWJ 👨‍👩‍👧 × 167 ❌（835 cp = 167 graphemes）
    //
    //   關鍵推理：若規則是 graphemes，
    //     ZWJ × 167 = 167 graphemes（< 500）→ 應該被接受
    //     實際被拒絕 → **規則不是 graphemes**
    //
    //   下列探針直接驗證這個推理，並把邊界釘死：
    { label: 'ZWJ × 400 (400 grapheme, 2800 cp)', text: '👨‍👩‍👧'.repeat(400) },
    { label: 'ZWJ × 400 + 中文 100', text: '👨‍👩‍👧'.repeat(400) + '茶'.repeat(100) },
    { label: 'ZWJ × 99 (99 grapheme, 693 cp)', text: '👨‍👩‍👧'.repeat(99) },
    { label: 'ZWJ × 100 (100 grapheme, 700 cp)', text: '👨‍👩‍👧'.repeat(100) },
    { label: 'ZWJ × 100 + 中文 400', text: '👨‍👩‍👧'.repeat(100) + '茶'.repeat(400) },
    { label: 'ZWJ × 100 + 中文 401', text: '👨‍👩‍👧'.repeat(100) + '茶'.repeat(401) },
    // keycap（3 cp / 1 grapheme）
    { label: 'keycap × 200 (200 grapheme, 600 cp)', text: '1️⃣'.repeat(200) },
    { label: 'keycap × 200 + 中文 300', text: '1️⃣'.repeat(200) + '茶'.repeat(300) },
    { label: 'keycap × 200 + 中文 301', text: '1️⃣'.repeat(200) + '茶'.repeat(301) },
    // 國旗（2 cp / 1 grapheme）
    { label: '國旗 × 250 (250 grapheme, 500 cp)', text: '🇹🇼'.repeat(250) },
    { label: '國旗 × 250 + 中文 1', text: '🇹🇼'.repeat(250) + '茶' },
  ];

  console.log('=== Threads 文字長度實測（只建立容器，不發布）===\n');
  for (const c of cases) {
    const r = await createContainer(c.text);
    const short = r.body.length > 320 ? r.body.slice(0, 320) + '…' : r.body;
    console.log(
      `${r.ok ? '✅ 接受' : '❌ 拒絕'} | ${c.label} | cp=${chars(c.text)} grapheme=${graphemes(c.text)} bytes=${bytes(c.text)} | HTTP ${r.status}`
    );
    if (!r.ok) console.log(`   → ${short}`);
    await new Promise((r2) => setTimeout(r2, 400));
  }
}

main().catch((e) => {
  console.error('失敗:', e.message);
  process.exit(1);
});
