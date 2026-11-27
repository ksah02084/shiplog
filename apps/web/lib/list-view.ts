import { isRangeParam } from '@shiplog/core/client';
import type { PeopleSort } from '@shiplog/db/read';
import { z } from 'zod';
import { withMonthPair } from './range-href';
import type { SearchParams } from './view-params';

// The query parameters of the list pages (dashboard and people) and their canonical form. No
// server-only imports (only types from the read package), so the proxy can canonicalize a URL
// before any page streams and answer with a real redirect.

const DEFAULT_RANGE = 'all';

/** The first value of a repeated query parameter. */
function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export type SortDirection = 'asc' | 'desc';

// Allowlists per table (UI 3). Typed against the read package, whose `PEOPLE_SORTS` stays the
// source of truth (a unit test compares the two).
export const DASHBOARD_SORTS = [
  'prs_merged',
  'reviews_substantive',
  'commits',
  'lines',
  'share',
  'active_weeks',
  'last_active',
  'name',
] as const satisfies readonly PeopleSort[];

export const PEOPLE_PAGE_SORTS = [
  ...DASHBOARD_SORTS,
  'lines_removed',
  'survival_rate',
  'issues_closed',
  'median_hours_to_merge',
  'approvals',
  'authors_reviewed',
  'first_responses',
  'tenure_days',
] as const satisfies readonly PeopleSort[];

/** Merged PRs is the default sort; a repository without PRs falls back to commits. */
export const DEFAULT_SORT = 'prs_merged';

/** The `sort` query value for a column: nothing for the default sort, which the URL implies. */
export function sortParam(sort: string): string | undefined {
  return sort === DEFAULT_SORT ? undefined : sort;
}

export const WEEKLY_METRICS = ['prs', 'commits', 'lines'] as const;
export type WeeklyMetricParam = (typeof WEEKLY_METRICS)[number];
export const DEFAULT_METRIC: WeeklyMetricParam = 'prs';

/** The direction a column starts in: names A-Z, every number highest first. */
export function defaultSortDir(sort: string): SortDirection {
  return sort === 'name' ? 'asc' : 'desc';
}

/** The validated view of a list page. `null` means "not given": the page picks its default. */
export interface ListView<S extends string> {
  range: string;
  metric: WeeklyMetricParam;
  sort: S | null;
  dir: SortDirection | null;
}

/**
 * Parses `range`, `metric`, `sort` and `dir` of a list page. Invalid values are dropped (they fall
 * back to the page default), and `canonicalQuery` is the shortest query string that names the same
 * view: defaults left out (including the default sort, `prs_merged`), parameters in a fixed
 * order. Pages and the proxy redirect to it when the request differs, so one view has one URL.
 * `metric` belongs to the dashboard only: with `{ metric: false }` it is dropped.
 */
export function parseListView<S extends string>(
  rawSearch: SearchParams,
  sorts: readonly [S, ...S[]],
  options: { metric?: boolean } = {},
): { view: ListView<S>; canonicalQuery: string; requestedQuery: string } {
  const search = withMonthPair(rawSearch);
  const rawRange = firstValue(search.range);
  const range = rawRange !== undefined && isRangeParam(rawRange) ? rawRange : DEFAULT_RANGE;
  const metric = z.enum(WEEKLY_METRICS).catch(DEFAULT_METRIC).parse(firstValue(search.metric));
  const parsedSort = z
    .enum(sorts)
    .nullable()
    .catch(null)
    .parse(firstValue(search.sort) ?? null);
  // The default sort is implied by leaving `sort` out.
  const sort = parsedSort === DEFAULT_SORT ? null : parsedSort;
  const parsedDir = z
    .enum(['asc', 'desc'])
    .nullable()
    .catch(null)
    .parse(firstValue(search.dir) ?? null);
  // A direction applies to the sort in use (the default one when none is given); the natural
  // direction of that column is implied.
  const dir =
    parsedDir !== null && parsedDir !== defaultSortDir(sort ?? DEFAULT_SORT) ? parsedDir : null;

  const pairs = (entries: [string, string | undefined][]) => {
    const query = entries
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');
    return query ? `?${query}` : '';
  };
  const canonicalQuery = pairs([
    ['range', range === DEFAULT_RANGE ? undefined : range],
    ['metric', options.metric === false || metric === DEFAULT_METRIC ? undefined : metric],
    ['sort', sort ?? undefined],
    ['dir', dir ?? undefined],
  ]);
  const requestedQuery = pairs(
    (['range', 'metric', 'sort', 'dir', 'from', 'to'] as const).flatMap((key) => {
      // The raw query: a `from`/`to` pair is never canonical, so it always redirects.
      const value = rawSearch[key];
      return value === undefined
        ? []
        : [[key, Array.isArray(value) ? value.join(',') : value] as [string, string]];
    }),
  );
  return { view: { range, metric, sort, dir }, canonicalQuery, requestedQuery };
}

const DASHBOARD_PATH = /^\/r\/[^/]+\/[^/]+$/;
const PEOPLE_PATH = /^\/r\/[^/]+\/[^/]+\/people$/;

/**
 * The canonical URL (path and query) of a dashboard or people request whose query is not
 * canonical, or null when the request is fine or is not one of those pages. The proxy redirects
 * to it, so the redirect is a real 3xx sent before anything streams.
 */
export function canonicalListRedirect(pathname: string, search: SearchParams): string | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const isPeople = PEOPLE_PATH.test(trimmed);
  if (!isPeople && !DASHBOARD_PATH.test(trimmed)) return null;
  const { canonicalQuery, requestedQuery } = isPeople
    ? parseListView(search, PEOPLE_PAGE_SORTS, { metric: false })
    : parseListView(search, DASHBOARD_SORTS);
  return requestedQuery === canonicalQuery ? null : `${trimmed}${canonicalQuery}`;
}
