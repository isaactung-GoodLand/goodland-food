import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Design token regression guard.
 *
 * Bug this prevents: Tailwind v4 silently drops any utility whose colour
 * variable is not defined in the `@theme` block. The original globals.css
 * only defined ink-900/700/500 and a partial forest/cream ramp, while the
 * markup used text-ink-400, border-ink-100, bg-ink-800, bg-forest-800 and
 * ~20 more — all rendering as no-ops with zero build-time warning.
 *
 * This test parses `@theme` out of globals.css and asserts every
 * `{utility}-{palette}-{shade}` used in src/ has a matching colour variable.
 */

const ROOT = join(__dirname, '..');
const CSS_PATH = join(ROOT, 'src/app/globals.css');
const SRC_DIR = join(ROOT, 'src');

const PALETTES = ['cream', 'ink', 'forest', 'tea', 'danger', 'success', 'warning', 'info'];
const UTILITIES = [
  'text', 'bg', 'border', 'ring', 'from', 'to', 'via', 'fill', 'stroke',
  'decoration', 'shadow', 'outline', 'accent', 'caret', 'divide', 'placeholder',
];

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectFiles(full, acc);
    else if (/\.(tsx?|css)$/.test(entry)) acc.push(full);
  }
  return acc;
}

function themeColorVars(css: string): Set<string> {
  const themeMatch = css.match(/@theme\s*\{([\s\S]*?)\n\}/);
  const body = themeMatch ? themeMatch[1] : css;
  const vars = new Set<string>();
  for (const m of body.matchAll(/--color-([a-z]+)-(\d+)\s*:/g)) {
    vars.add(`${m[1]}-${m[2]}`);
  }
  return vars;
}

describe('design tokens', () => {
  const css = readFileSync(CSS_PATH, 'utf-8');
  const defined = themeColorVars(css);

  it('defines the full primitive ramps', () => {
    // Every palette must have a contiguous 50..900-ish ramp.
    const expected = [
      'cream-50', 'cream-100', 'cream-200', 'cream-300',
      'ink-50', 'ink-100', 'ink-200', 'ink-300', 'ink-400', 'ink-500',
      'ink-600', 'ink-700', 'ink-800', 'ink-900',
      'forest-50', 'forest-100', 'forest-200', 'forest-300', 'forest-400',
      'forest-500', 'forest-600', 'forest-700', 'forest-800', 'forest-900',
      'tea-100', 'tea-200', 'tea-300', 'tea-400', 'tea-500', 'tea-600', 'tea-700',
    ];
    const missing = expected.filter((v) => !defined.has(v));
    expect(missing, `undefined --color-* vars: ${missing.join(', ')}`).toEqual([]);
  });

  it('every colour utility used in src/ resolves to a defined token', () => {
    const utilRe = new RegExp(
      `\\b(${UTILITIES.join('|')})-(${PALETTES.join('|')})-(\\d{2,3})\\b`,
      'g',
    );

    const missing: string[] = [];
    const seen = new Set<string>();

    for (const file of collectFiles(SRC_DIR)) {
      if (file.endsWith('globals.css')) continue;
      const content = readFileSync(file, 'utf-8');
      for (const m of content.matchAll(utilRe)) {
        const token = `${m[2]}-${m[3]}`;
        seen.add(token);
        if (!defined.has(token)) {
          missing.push(`${relative(ROOT, file)}: ${m[0]}`);
        }
      }
    }

    expect(
      missing,
      `Undefined colour tokens (Tailwind v4 drops these silently):\n${missing.join('\n')}`,
    ).toEqual([]);
    expect(seen.size, 'expected the scan to actually find colour utilities').toBeGreaterThan(10);
  });

  it('no hardcoded hex colours outside the token definition files', () => {
    const offenders: string[] = [];
    const allowed = new Set([
      'src/app/globals.css',       // canonical token source
      'src/lib/design-tokens.ts',  // TS mirror
    ]);

    for (const file of collectFiles(SRC_DIR)) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      if (allowed.has(rel)) continue;
      const content = readFileSync(file, 'utf-8');
      const hits = content.match(/#[0-9A-Fa-f]{6}\b/g);
      if (hits) offenders.push(`${rel}: ${hits.join(', ')}`);
    }

    expect(
      offenders,
      `Hardcoded hex found — use design tokens instead:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });
});
