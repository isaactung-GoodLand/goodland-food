# Goodland Food Tech — Design System Master File

> **LOGIC:** When building a specific page, first check `design-system/pages/[page-name].md`.
> If that file exists, its rules **override** this Master file.
> If not, strictly follow the rules below.

---

**Project:** Goodland Food Tech (甘田食品科技)
**Generated:** 2026-12-13
**Style:** Nature Distilled — muted earthy, warm, handmade, artisan quality
**Canonical tokens:** `src/app/globals.css` (`@theme` block)
**TS mirror:** `src/lib/design-tokens.ts` (for SVG fills, inline styles, chart series)
**Token files:** `tokens.json` (W3C DTCG JSON) · `tokens.css` (`:root` custom properties)

---

## Global Rules

### 1. Token Architecture (two layers)

```
Layer 1 — PRIMITIVES   cream-* / ink-* / forest-* / tea-* / danger-* / success-* …
                        Raw palette. Changes rarely (brand re-approval).
Layer 2 — SEMANTIC     background / surface / foreground / border / primary /
                        accent / ring + on-* variants
                        Components consume ONLY these.
```

**Rule:** components never reference a primitive directly for meaning. Use
`bg-surface`, `text-foreground-muted`, `border-border`, `bg-primary` — not
`bg-white`, `text-gray-500`, `border-gray-200`.

**Exception:** third-party brand marks (media outlet logos) stay literal — see
`OUTLET_COLORS` in `design-tokens.ts`.

### 2. Color Palette

| Role | Hex | CSS Variable |
|------|-----|--------------|
| Background | `#FBF8F3` | `--color-background` (cream-50) |
| Surface | `#FFFFFF` | `--color-surface` |
| Surface muted | `#F5EFE5` | `--color-surface-muted` (cream-100) |
| Surface sunken | `#EAE0CE` | `--color-surface-sunken` (cream-200) |
| Foreground | `#0F1A14` | `--color-foreground` (ink-900) |
| Foreground muted | `#5A6B5F` | `--color-foreground-muted` (ink-500) |
| Foreground subtle | `#74857B` | `--color-foreground-subtle` (ink-400) |
| Foreground inverted | `#FBF8F3` | `--color-foreground-inverted` (cream-50) |
| Border | `#EAE0CE` | `--color-border` (cream-200) |
| Border strong | `#C6CEC9` | `--color-border-strong` (ink-200) |
| Primary | `#3F6339` | `--color-primary` (forest-600) |
| Primary hover | `#2F4D2B` | `--color-primary-hover` (forest-700) |
| On primary | `#FFFFFF` | `--color-primary-foreground` |
| Accent / CTA | `#8C6A3A` | `--color-accent` (tea-500) |
| On accent | `#FFFFFF` | `--color-accent-foreground` |
| Ring | `#4F7A4A` | `--color-ring` (forest-500) |
| Destructive | `#C0392B` | `--color-danger-500` |

**Contrast baseline:** body text on background ≥ 7:1; muted text ≥ 4.5:1;
white text on `primary` ≥ 5.9:1. Never use `tea-300` for text on cream — it
is a decorative rule/gradient color only.

**Status colors are reserved:** `danger` / `success` / `warning` / `info` are
for state, never decoration. Never use them to tint a marketing surface.

### 3. Typography

- **Display / headings:** Fraunces (serif, optical size axis) + Noto Serif TC
- **Body / UI:** Inter + Noto Sans TC
- **Mood:** editorial, warm, crafted, premium-but-not-luxurious

| Role | Class | Notes |
|------|-------|-------|
| Hero H1 | `font-serif font-light text-[clamp(2.5rem,6vw,5rem)] leading-[1.02] tracking-tight` | One emphasis span, `italic text-forest-700` |
| Section H2 | `font-serif text-3xl md:text-4xl font-light` | |
| Body | `text-base md:text-lg text-foreground-muted leading-relaxed` | max-width 42–56ch |
| Label / eyebrow | `text-xs uppercase tracking-[0.2em]` | paired with forest pill |
| Data | `font-serif font-semibold` | admin surfaces only |

**Rule:** Chinese body copy uses the sans stack; Chinese headings use the serif
stack. Mixed-script lines must not switch families mid-word.

### 4. Spacing

| Token | Value | Usage |
|-------|-------|-------|
| `--space-xs` | 4px | Tight gaps |
| `--space-sm` | 8px | Icon gaps, inline spacing |
| `--space-md` | 16px | Standard padding |
| `--space-lg` | 24px | Section padding |
| `--space-xl` | 32px | Large gaps |
| `--space-2xl` | 48px | Section margins |
| `--space-3xl` | 64px | Hero padding |

Section rhythm: `py-16` for standard sections, `py-24` for major breaks.
Content width: `container-x` (`max-w-7xl`, `px-6 md:px-10 lg:px-16`).

### 5. Radii

| Token | Value | Usage |
|-------|-------|-------|
| `--radius-sm` | 0.5rem | Chips, small inputs |
| `--radius-md` | 0.875rem | Buttons, inputs, small cards |
| `--radius-lg` | 1.5rem | Feature cards |
| `--radius-xl` | 2rem | Hero panels, media tiles |

Radii should feel hand-rounded, not pill-sharp and not fully circular.

### 6. Shadows

| Token | Value | Usage |
|-------|-------|-------|
| `--shadow-soft` | `0 1px 2px rgba(15,26,20,0.04)` | Subtle lift |
| `--shadow-card` | `0 4px 16px rgba(15,26,20,0.06)` | Cards, buttons |
| `--shadow-lift` | `0 12px 32px rgba(15,26,20,0.10)` | Hover lift, featured |
| `--shadow-inset` | `inset 0 1px 0 rgba(255,255,255,0.6)` | Glass panels |

Never use pure black shadows — tint them with `--color-foreground` so they
sit in the warm palette.

### 7. Motion

| Token | Value | Usage |
|-------|-------|-------|
| `--duration-fast` | 150ms | Micro states |
| `--duration-base` | 250ms | Standard transitions |
| `--duration-slow` | 400ms | Panel / carousel transitions |
| `--ease-out-soft` | `cubic-bezier(0.16, 1, 0.3, 1)` | Reveal + entrances |

Entrance: `.reveal` (fade-up 24px, 0.9s) with `.reveal-delay-1..4`.
Hover: transform only (translate), never scale — scale shifts layout.
**`prefers-reduced-motion` is already handled globally in `globals.css`** —
do not add per-component motion workarounds.

---

## Component Specs

### Buttons

```css
.btn-primary {
  background: var(--color-primary);
  color: var(--color-primary-foreground);
  padding: 12px 24px;
  border-radius: var(--radius-md);
  font-weight: 600;
  transition: background-color var(--duration-base) var(--ease-out-soft);
  cursor: pointer;
}
.btn-primary:hover { background: var(--color-primary-hover); }

.btn-secondary {
  background: transparent;
  color: var(--color-foreground);
  border: 1px solid var(--color-border-strong);
  padding: 12px 24px;
  border-radius: var(--radius-md);
  font-weight: 600;
  transition: all var(--duration-base) var(--ease-out-soft);
  cursor: pointer;
}
```

### Cards

```css
.card {
  background: var(--color-surface);
  border-radius: var(--radius-lg);
  padding: 24px;
  box-shadow: var(--shadow-card);
  transition: box-shadow var(--duration-base) var(--ease-out-soft),
              transform var(--duration-base) var(--ease-out-soft);
}
.card:hover {
  box-shadow: var(--shadow-lift);
  transform: translateY(-2px);
}
```

### Inputs

```css
.input {
  padding: 12px 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: 16px;
  background: var(--color-surface);
  transition: border-color var(--duration-base) var(--ease-out-soft);
}
.input:focus-visible {
  border-color: var(--color-ring);
  outline: none;
  box-shadow: 0 0 0 3px rgb(79 122 74 / 0.3);
}
```

---

## Page Pattern

**Hero + Proof + Product + CTA**

1. Hero — headline + subcopy + primary CTA, optional banner video / carousel
2. Proof — media mentions, trust signals, stats
3. Product — 3 featured products with channel badges
4. Story — origin, craft, sourcing (deeper scroll narrative)
5. CTA — purchase channels + contact

- CTA placement: sticky in hero + a final full-width CTA block
- Section order stays fixed; content length varies

---

## Anti-Patterns (Do NOT Use)

- ❌ **Cheap visuals** — no stock-photo gradients, no neon-on-dark
- ❌ **Fast animations** — nothing under 150ms; reveals are 900ms
- ❌ **Emojis as icons** — use SVG (lucide-react is already a dependency)
- ❌ **Missing `cursor-pointer`** — every clickable element
- ❌ **Layout-shifting hovers** — no scale, only translate
- ❌ **Low contrast text** — 4.5:1 minimum, 7:1 for body
- ❌ **Instant state changes** — always 150–300ms transitions
- ❌ **Invisible focus states** — visible focus ring required
- ❌ **Undefined Tailwind color utilities** — every `*-{color}-{shade}` used in
  markup must exist in the `@theme` block. Tailwind v4 silently drops
  utilities whose variable is undefined (this bug shipped `text-ink-400`,
  `border-ink-100`, `bg-ink-800` and others as no-ops before the primitive
  ramps were completed).

---

## Pre-Delivery Checklist

- [ ] No emojis used as icons (lucide-react SVG instead)
- [ ] All new colors defined in `@theme` before use in markup
- [ ] `cursor-pointer` on all clickable elements
- [ ] Hover states with smooth transitions (150–300ms)
- [ ] Text contrast 4.5:1 minimum (7:1 for body copy)
- [ ] Focus states visible for keyboard navigation
- [ ] `prefers-reduced-motion` respected (globals.css handles it)
- [ ] Responsive: 375px, 768px, 1024px, 1440px
- [ ] No content hidden behind fixed navbars
- [ ] No horizontal scroll on mobile
- [ ] No hardcoded hex in `.tsx`/`.ts` — use `design-tokens.ts` or CSS vars

---

## References

- `tokens.json` — W3C DTCG token document
- `tokens.css` — `:root` custom properties
- `src/lib/design-tokens.ts` — TS mirror for SVG / inline styles
- `src/app/globals.css` — canonical `@theme` definition
