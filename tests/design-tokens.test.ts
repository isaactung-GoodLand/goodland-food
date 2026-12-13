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

/**
 * Semantic + categorical tokens are used WITHOUT a numeric shade
 * (e.g. `bg-surface`, `text-foreground-muted`, `border-category-1`).
 * Tailwind v4 drops those just as silently as the numbered ones, so they
 * need their own guard.
 *
 * This is matched by PATTERN, not by an enumeration of known names — an
 * enumeration would happily ignore a typo like `category-99`, which is
 * exactly the class of bug we are guarding against.
 */
const SEMANTIC_TOKEN_PATTERNS: readonly RegExp[] = [
  /^background$/,
  /^surface(-muted)?$/,
  /^foreground(-muted|-subtle|-inverted|-on-dark)?$/,
  /^border(-strong)?$/,
  /^primary(-hover|-foreground|-foreground-hover)?$/,
  /^accent(-foreground|-on-dark)?$/,
  /^ring$/,
  /^overlay-(from|via|to)$/,
  /^category-\d+$/,          // categorical — number is unbounded on purpose
];

const SEMANTIC_TOKENS = [
  'background', 'surface', 'surface-muted', 'foreground', 'foreground-muted',
  'foreground-subtle', 'foreground-inverted', 'foreground-on-dark',
  'border', 'border-strong', 'primary', 'primary-hover', 'primary-foreground',
  'primary-foreground-hover', 'accent', 'accent-foreground', 'accent-on-dark',
  'ring', 'overlay-from', 'overlay-via', 'overlay-to',
];
const CATEGORICAL_TOKENS = Array.from({ length: 9 }, (_, i) => `category-${i + 1}`);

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
  // semantic + categorical tokens have no numeric shade
  for (const m of body.matchAll(/--color-([a-z]+(?:-[a-z]+)*)\s*:/g)) {
    vars.add(m[1]);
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

  it('every semantic / categorical utility used in src/ resolves to a defined token', () => {
    // Match ANY utility whose colour part looks like a semantic token
    // (pattern-based, so an unknown name like `category-99` is caught).
    const utilRe = new RegExp(
      `\\b(?:${UTILITIES.join('|')})-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![a-z0-9-])`,
      'g',
    );
    const isSemanticish = (t: string) => SEMANTIC_TOKEN_PATTERNS.some((p) => p.test(t));

    const missing: string[] = [];
    const seen = new Set<string>();

    for (const file of collectFiles(SRC_DIR)) {
      if (file.endsWith('globals.css')) continue;
      const content = readFileSync(file, 'utf-8');
      for (const m of content.matchAll(utilRe)) {
        const token = m[1];
        if (!isSemanticish(token)) continue;
        seen.add(token);
        if (!defined.has(token)) {
          missing.push(`${relative(ROOT, file)}: ${m[0]}`);
        }
      }
    }

    expect(
      missing,
      `Undefined semantic tokens (Tailwind v4 drops these silently):\n${missing.join('\n')}`,
    ).toEqual([]);
    expect(seen.size, 'expected the scan to actually find semantic utilities').toBeGreaterThan(3);
  });

  it('categorical + semantic text tokens meet WCAG AA on both page backgrounds', () => {
    // Category colours are used as small text on white cards AND on the
    // cream page background. Both must clear 4.5:1.
    const css = readFileSync(CSS_PATH, 'utf-8');
    const themeMatch = css.match(/@theme\s*\{([\s\S]*?)\n\}/);
    const body = themeMatch ? themeMatch[1] : css;

    const raw = new Map<string, string>();
    for (const m of body.matchAll(/--color-([a-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})/g)) {
      raw.set(m[1], m[2]);
    }
    const resolve = (name: string): string | undefined => {
      const direct = raw.get(name);
      if (direct) return direct;
      const ref = body.match(new RegExp(`--color-${name.replace(/-/g, '\\-')}\\s*:\\s*var\\(--color-([a-z0-9-]+)\\)`));
      return ref ? raw.get(ref[1]) : undefined;
    };

    const toRgb = (hex: string): [number, number, number] => [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
    const lum = ([r, g, b]: [number, number, number]): number => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: string, b: string): number => {
      const l1 = lum(toRgb(a));
      const l2 = lum(toRgb(b));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const PAGE_BG = '#FBF8F3'; // cream — the page background
    const CARD_BG = '#FFFFFF'; // white — card surfaces

    const failures: string[] = [];
    const check = (token: string) => {
      const hex = resolve(token);
      if (!hex) {
        failures.push(`${token}: unresolved`);
        return;
      }
      const min = Math.min(ratio(hex, PAGE_BG), ratio(hex, CARD_BG));
      if (min < 4.5) failures.push(`${token} (${hex}): min contrast ${min.toFixed(2)} < 4.5`);
    };

    for (const t of CATEGORICAL_TOKENS) check(t);
    for (const t of ['primary', 'accent', 'foreground-muted']) check(t);

    expect(
      failures,
      `WCAG AA failures (4.5:1 required for body text):\n${failures.join('\n')}`,
    ).toEqual([]);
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
