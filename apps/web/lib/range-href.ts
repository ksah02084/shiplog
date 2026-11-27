import { isRangeParam } from '@shiplog/core/client';

// Builds the URL a range choice leads to: the page path, the new range, and the other view
// parameters (`tab`, `metric`, `sort`, `dir`) carried over. Shared by the range picker's links and form;
// no server imports, so a client component can use it.

const DEFAULT_RANGE = 'all';
// Parameters equal to these are left out, so a link is already canonical and never redirects.
const DEFAULTS: KeptParams = { tab: 'overview', metric: 'prs', sort: 'prs_merged' };
const KEPT = ['tab', 'metric', 'sort', 'dir'] as const;

export type KeptParams = Partial<Record<(typeof KEPT)[number], string>>;

/** `path` with `range` (omitted for `all`) followed by the kept parameters in a fixed order. */
export function rangeHref(path: string, range: string, kept: KeptParams): string {
  const pairs: [string, string][] = [];
  if (range !== DEFAULT_RANGE) pairs.push(['range', range]);
  for (const key of KEPT) {
    const value = kept[key];
    if (value && value !== DEFAULTS[key]) pairs.push([key, value]);
  }
  const query = pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return query ? `${path}?${query}` : path;
}

/** Splits `2026-01..2026-03` into its two months, or null when it is not a month range. */
export function splitMonthRange(range: string): { from: string; to: string } | null {
  const match = /^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/.exec(range);
  return match?.[1] && match[2] ? { from: match[1], to: match[2] } : null;
}

/** The `range` param for two `<input type="month">` values, or null when one is empty. */
export function monthRange(from: string, to: string): string | null {
  const month = /^\d{4}-\d{2}$/;
  return month.test(from) && month.test(to) ? `${from}..${to}` : null;
}

type Query = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The custom range form is a plain GET form, so without JavaScript (or before hydration) it sends
 * `from` and `to`. A valid pair becomes `range=<from>..<to>`; an invalid pair is dropped without
 * being echoed. Either way `from` and `to` are removed, so canonicalization redirects to the clean URL.
 */
export function withMonthPair<T extends Query>(search: T): T {
  if (search.from === undefined && search.to === undefined) return search;
  const { from, to, ...rest } = search;
  const next = monthRange(first(from) ?? '', first(to) ?? '');
  return (next !== null && isRangeParam(next) ? { ...rest, range: next } : rest) as T;
}
