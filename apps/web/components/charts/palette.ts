// Chart colours. The values live in styles/globals.css (tokens and the categorical palette of UI
// 2.2); charts need concrete colour strings (SVG attributes cannot use `var()`), so the wrapper
// reads them once at mount and again whenever the theme changes.

/** People get one of seven hues; anyone beyond that is "Others" in neutral gray. */
export const SERIES_SLOT_COUNT = 7;

export interface ChartTheme {
  fg: string;
  fgMuted: string;
  fgSubtle: string;
  border: string;
  borderStrong: string;
  surface: string;
  accent: string;
  /** Knowledge-risk marker; always paired with an icon and a label. */
  warn: string;
  /** Slots 1-7, index 0 = slot 1. */
  series: readonly string[];
  other: string;
  fontFamily: string;
}

type CssValues = Pick<CSSStyleDeclaration, 'getPropertyValue'> & { fontFamily?: string };

/** Resolves the theme from the CSS variables of `style` (usually the computed style of `<html>`). */
export function readChartTheme(style: CssValues): ChartTheme {
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    fg: read('--fg'),
    fgMuted: read('--fg-muted'),
    fgSubtle: read('--fg-subtle'),
    border: read('--border'),
    borderStrong: read('--border-strong'),
    surface: read('--surface'),
    accent: read('--accent'),
    warn: read('--warn'),
    series: Array.from({ length: SERIES_SLOT_COUNT }, (_, index) => read(`--series-${index + 1}`)),
    other: read('--series-other'),
    fontFamily: style.fontFamily ?? 'sans-serif',
  };
}

/** Colour for a person's slot (1-7); `null` or an out-of-range slot is "Others". */
export function seriesColor(theme: ChartTheme, slot: number | null): string {
  if (slot === null) return theme.other;
  return theme.series[slot - 1] ?? theme.other;
}

const SLOT_CLASSES = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
  'bg-series-7',
] as const;

/**
 * Tailwind class that paints a swatch in a person's slot colour (`null` = Others). The class
 * names are spelled out so Tailwind finds them; the colours are the same CSS variables charts read.
 */
export function slotClass(slot: number | null): string {
  return (slot === null ? undefined : SLOT_CLASSES[slot - 1]) ?? 'bg-series-other';
}

function parseHex(color: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  const digits = match?.[1];
  if (!digits) return null;
  const full = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits;
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/**
 * `weight` of `color` over `base` (0 = base, 1 = color), as a hex string. Charts need concrete
 * colours, so the accent ramp of a shaded tile is mixed here; anything that is not a hex colour
 * comes back as `color`.
 */
export function mixColors(color: string, base: string, weight: number): string {
  const top = parseHex(color);
  const bottom = parseHex(base);
  if (!top || !bottom) return color;
  const mixed = top.map((channel, index) =>
    Math.round(channel * weight + (bottom[index] as number) * (1 - weight)),
  );
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
