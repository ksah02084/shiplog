import { isRangeParam } from '@shiplog/core/client';
import { withMonthPair } from './range-href';
import type { SearchParams } from './view-params';

// The query parameters of the area page (UI 3, 4.6): `range` and the weekly chart's `metric`, the
// sub-areas table's `sort` and `dir`, and the PR list's `page`. Like `list-view.ts`, this has no
// server-only imports, so the proxy can canonicalize a URL before any page streams. The allowlists
// repeat the read package's constants (a unit test compares them).

export const AREA_SORT_VALUES = ['lines', 'name', 'files', 'bus_factor'] as const;
export type AreaSortParam = (typeof AREA_SORT_VALUES)[number];
export const DEFAULT_AREA_SORT: AreaSortParam = 'lines';

export const AREA_METRIC_VALUES = ['prs', 'commits', 'lines'] as const;
export type AreaMetricParam = (typeof AREA_METRIC_VALUES)[number];
export const DEFAULT_AREA_METRIC: AreaMetricParam = 'prs';

export type SortDirection = 'asc' | 'desc';

/** The direction a column starts in: names A-Z and bus factor lowest first, sizes largest first. */
export function areaSortDir(sort: string): SortDirection {
  return sort === 'name' || sort === 'bus_factor' ? 'asc' : 'desc';
}

const DEFAULT_RANGE = 'all';
/** Pages beyond this are not real: the PR list of one area never has a million pages. */
const MAX_PAGE = 100_000;

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export interface AreaViewInput {
  range?: string | undefined;
  metric?: string | undefined;
  sort?: string | null | undefined;
  dir?: string | null | undefined;
  page?: number | string | null | undefined;
}

/** The validated view of an area page; `null` means "not given": the default applies. */
export interface AreaView {
  range: string;
  metric: AreaMetricParam;
  sort: AreaSortParam | null;
  dir: SortDirection | null;
  /** From 1. */
  page: number;
}

const isSort = (value: string | null | undefined): value is AreaSortParam =>
  (AREA_SORT_VALUES as readonly (string | null | undefined)[]).includes(value);

const isMetric = (value: string | undefined): value is AreaMetricParam =>
  (AREA_METRIC_VALUES as readonly (string | undefined)[]).includes(value);

function parsePage(value: number | string | null | undefined): number {
  const text = typeof value === 'number' ? String(value) : value;
  if (text === undefined || text === null || !/^[1-9][0-9]{0,5}$/.test(text)) return 1;
  return Math.min(Number(text), MAX_PAGE);
}

/**
 * Normalizes a requested view: invalid values fall back to defaults, a direction equal to the
 * sort's natural one becomes null, and so does the default sort.
 */
export function normalizeAreaView(input: AreaViewInput): AreaView {
  const range =
    input.range !== undefined && isRangeParam(input.range) ? input.range : DEFAULT_RANGE;
  const metric = isMetric(input.metric) ? input.metric : DEFAULT_AREA_METRIC;
  const requested = isSort(input.sort) ? input.sort : null;
  const effective = requested ?? DEFAULT_AREA_SORT;
  const dir =
    (input.dir === 'asc' || input.dir === 'desc') && input.dir !== areaSortDir(effective)
      ? input.dir
      : null;
  return {
    range,
    metric,
    sort: requested === DEFAULT_AREA_SORT ? null : requested,
    dir,
    page: parsePage(input.page),
  };
}

/** The shortest query string naming the view: defaults left out, parameters in a fixed order. */
export function areaViewQuery(view: AreaViewInput): string {
  const normal = normalizeAreaView(view);
  const pairs: [string, string][] = [];
  if (normal.range !== DEFAULT_RANGE) pairs.push(['range', normal.range]);
  if (normal.metric !== DEFAULT_AREA_METRIC) pairs.push(['metric', normal.metric]);
  if (normal.sort) pairs.push(['sort', normal.sort]);
  if (normal.dir) pairs.push(['dir', normal.dir]);
  if (normal.page > 1) pairs.push(['page', String(normal.page)]);
  const query = pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return query ? `?${query}` : '';
}

const REQUEST_KEYS = ['range', 'metric', 'sort', 'dir', 'page', 'from', 'to'] as const;

/**
 * Parses an area page request. `canonicalQuery` is `areaViewQuery` of the parsed view and
 * `requestedQuery` the known parameters as they were sent; pages and the proxy redirect to the
 * canonical form when they differ, so one view has one URL.
 */
export function parseAreaView(rawSearch: SearchParams): {
  view: AreaView;
  canonicalQuery: string;
  requestedQuery: string;
} {
  const search = withMonthPair(rawSearch);
  const view = normalizeAreaView({
    range: firstValue(search.range),
    metric: firstValue(search.metric),
    sort: firstValue(search.sort),
    dir: firstValue(search.dir),
    page: firstValue(search.page),
  });
  const requestedQuery = REQUEST_KEYS.flatMap((key) => {
    const value = rawSearch[key];
    return value === undefined
      ? []
      : [`${key}=${encodeURIComponent(Array.isArray(value) ? value.join(',') : value)}`];
  }).join('&');
  return {
    view,
    canonicalQuery: areaViewQuery(view),
    requestedQuery: requestedQuery ? `?${requestedQuery}` : '',
  };
}

/** An area page address: `/r/:owner/:repo/areas` (the root) or with a path after it. */
const AREA_PATH = /^\/r\/[^/]+\/[^/]+\/areas(?:\/.*)?$/;

/**
 * The canonical URL of an area page request whose query is not canonical, or null when it is fine
 * or is not an area page. The proxy redirects to it before anything streams. The path is kept as
 * the request wrote it (apart from a trailing slash).
 */
export function canonicalAreaRedirect(pathname: string, search: SearchParams): string | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (!AREA_PATH.test(trimmed)) return null;
  const { canonicalQuery, requestedQuery } = parseAreaView(search);
  return requestedQuery === canonicalQuery ? null : `${trimmed}${canonicalQuery}`;
}
