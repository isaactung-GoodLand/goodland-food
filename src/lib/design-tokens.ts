/**
 * Goodland Food Tech — Design Tokens (TypeScript mirror)
 *
 * Single source of truth for colors used in non-CSS contexts:
 * SVG fills/strokes, inline styles, chart series, third-party embeds.
 *
 * CSS consumers should use the semantic Tailwind classes instead
 * (bg-background, text-foreground, border-border, bg-primary …).
 * When a brand color changes, change it here AND in src/app/globals.css —
 * the CSS `@theme` block is the canonical definition; this file mirrors it.
 */

/* ── Primitives ──────────────────────────────────────────────────────── */

export const CREAM = {
  50: "#FBF8F3",
  100: "#F5EFE5",
  200: "#EAE0CE",
  300: "#DDD0BA",
} as const;

export const INK = {
  50: "#F2F4F3",
  100: "#E3E7E4",
  200: "#C6CEC9",
  300: "#9BA9A1",
  400: "#74857B",
  500: "#5A6B5F",
  600: "#465549",
  700: "#2A3A30",
  800: "#1E2B23",
  900: "#0F1A14",
} as const;

export const FOREST = {
  50: "#EEF5EE",
  100: "#DFEADF",
  200: "#B7CFB0",
  300: "#9CBC94",
  400: "#6E9A69",
  500: "#4F7A4A",
  600: "#3F6339",
  700: "#2F4D2B",
  800: "#243D21",
  900: "#1A2E18",
} as const;

export const TEA = {
  100: "#F3E9D5",
  200: "#E7D5AC",
  300: "#C9A66B",
  400: "#A98750",
  500: "#8C6A3A",
  600: "#6E5230",
  700: "#523D24",
} as const;

export const STATUS = {
  danger: "#C0392B",
  dangerMuted: "#F8E4E1",
  success: "#2E7D52",
  successMuted: "#DFF0E5",
  warning: "#B4762A",
  warningMuted: "#F8ECD8",
  info: "#3B6EA5",
  infoMuted: "#E1ECF6",
  neutral: "#9CA3AF",
} as const;

/* ── Semantic ────────────────────────────────────────────────────────── */

export const SEMANTIC = {
  background: CREAM[50],
  surface: "#FFFFFF",
  surfaceMuted: CREAM[100],
  foreground: INK[900],
  foregroundMuted: INK[500],
  foregroundSubtle: INK[400],
  foregroundInverted: CREAM[50],
  border: CREAM[200],
  borderStrong: INK[200],
  primary: FOREST[600],
  primaryHover: FOREST[700],
  primaryForeground: "#FFFFFF",
  accent: TEA[500],
  accentForeground: "#FFFFFF",
  ring: FOREST[500],
} as const;

/**
 * Brand-ramp gradient used by the Taiwan coverage heatmap.
 * cream → forest, matching the marketing palette.
 */
export const MAP_HEAT_RAMP: ReadonlyArray<readonly [number, number, number]> = [
  [232, 228, 218],
  [200, 214, 196],
  [150, 180, 152],
  [96, 140, 104],
  [52, 105, 68],
  [30, 78, 48],
];

/** Zero-value (no data) fill for the coverage heatmap. */
export const MAP_NO_DATA = "#E8E4DA";

/** Map label: dark glyph with a light halo so text reads on any fill. */
export const MAP_LABEL = {
  fill: "#16351F",
  stroke: CREAM[50],
} as const;

/**
 * Media outlet brand marks for /press.
 * These are third-party trademarks — intentionally kept as literal brand
 * colors rather than mapped onto Goodland's palette.
 */
export const OUTLET_COLORS = {
  HKET: "#A8201A",
  LTN: "#1F4E9D",
  TVBS: "#000000",
  FOCUS_TAIWAN: "#0F4A2A",
  SFF: TEA[500],
} as const;
