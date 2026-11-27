import { isRangeParam } from '@shiplog/core/client';
import { withMonthPair } from './range-href';
import type { SearchParams } from './view-params';

// The query parameters of the person profile (UI 3, 4.5): `range`, `tab`, and per tab either the
// overview's activity `metric` or the table's `sort` and `dir`. Like `list-view.ts`, this has no
// server-only imports, so the proxy can canonicalize a URL before any page streams. The allowlists
// repeat the read package's constants (a unit test compares them).

export const PERSON_TAB_VALUES = ['overview', 'prs', 'reviews', 'areas'] as const;
export type PersonTabParam = (typeof PERSON_TAB_VALUES)[number];
export const DEFAULT_PERSON_TAB: PersonTabParam = 'overview';

export const PERSON_METRIC_VALUES = ['prs', 'commits', 'reviews'] as const;
export type PersonMetricParam = (typeof PERSON_METRIC_VALUES)[number];
export const DEFAULT_PERSON_METRIC: PersonMetricParam = 'prs';

/** Sort keys of each table tab; the first is the tab's default. */
export const PERSON_TAB_SORTS = {
  prs: ['merged', 'number', 'kind', 'lines'],
  reviews: ['date', 'number', 'author'],
  areas: ['surviving', 'share', 'lines', 'last', 'area'],
} as const;

type SortedTab = keyof typeof PERSON_TAB_SORTS;

export type SortDirection = 'asc' | 'desc';

export function defaultPersonSort(tab: SortedTab): string {
  return PERSON_TAB_SORTS[tab][0];
}

/** The direction a column starts in: names, kinds and paths A-Z, everything else largest or newest first. */
export function personSortDir(sort: string): SortDirection {
  return sort === 'area' || sort === 'author' || sort === 'kind' ? 'asc' : 'desc';
}

const DEFAULT_RANGE = 'all';

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export interface PersonViewInput {
  range?: string | undefined;
  tab?: string | undefined;
  metric?: string | undefined;
  sort?: string | null | undefined;
  dir?: string | null | undefined;
}

/** The validated view of a person page; `null` means "not given": the tab's default applies. */
export interface PersonView {
  range: string;
  tab: PersonTabParam;
  metric: PersonMetricParam;
  sort: string | null;
  dir: SortDirection | null;
}

function isTab(value: string | undefined): value is PersonTabParam {
  return (PERSON_TAB_VALUES as readonly string[]).includes(value ?? '');
}

function isMetric(value: string | undefined): value is PersonMetricParam {
  return (PERSON_METRIC_VALUES as readonly string[]).includes(value ?? '');
}

/**
 * Normalizes a requested view: invalid values fall back to defaults, parameters that do not apply
 * to the tab are dropped (`metric` only on the overview, `sort` and `dir` only on table tabs), and
 * a sort or direction equal to the tab's default becomes null.
 */
export function normalizePersonView(input: PersonViewInput): PersonView {
  const range =
    input.range !== undefined && isRangeParam(input.range) ? input.range : DEFAULT_RANGE;
  const tab = isTab(input.tab) ? input.tab : DEFAULT_PERSON_TAB;
  if (tab === 'overview') {
    const metric = isMetric(input.metric) ? input.metric : DEFAULT_PERSON_METRIC;
    return { range, tab, metric, sort: null, dir: null };
  }
  const allowed: readonly string[] = PERSON_TAB_SORTS[tab];
  const requested = input.sort ?? undefined;
  const sort = requested !== undefined && allowed.includes(requested) ? requested : null;
  const effective = sort ?? defaultPersonSort(tab);
  const dir =
    (input.dir === 'asc' || input.dir === 'desc') && input.dir !== personSortDir(effective)
      ? input.dir
      : null;
  // The default sort is implied by leaving `sort` out.
  return {
    range,
    tab,
    metric: DEFAULT_PERSON_METRIC,
    sort: sort === defaultPersonSort(tab) ? null : sort,
    dir,
  };
}

/** The shortest query string naming the view: defaults left out, parameters in a fixed order. */
export function personViewQuery(view: PersonViewInput): string {
  const normal = normalizePersonView(view);
  const pairs: [string, string][] = [];
  if (normal.range !== DEFAULT_RANGE) pairs.push(['range', normal.range]);
  if (normal.tab !== DEFAULT_PERSON_TAB) pairs.push(['tab', normal.tab]);
  if (normal.tab === 'overview' && normal.metric !== DEFAULT_PERSON_METRIC) {
    pairs.push(['metric', normal.metric]);
  }
  if (normal.sort) pairs.push(['sort', normal.sort]);
  if (normal.dir) pairs.push(['dir', normal.dir]);
  const query = pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return query ? `?${query}` : '';
}

const REQUEST_KEYS = ['range', 'tab', 'metric', 'sort', 'dir', 'from', 'to'] as const;

/**
 * Parses a person page request. `canonicalQuery` is `personViewQuery` of the parsed view and
 * `requestedQuery` the known parameters as they were sent; pages and the proxy redirect to the
 * canonical form when they differ, so one view has one URL.
 */
export function parsePersonView(rawSearch: SearchParams): {
  view: PersonView;
  canonicalQuery: string;
  requestedQuery: string;
} {
  const search = withMonthPair(rawSearch);
  const view = normalizePersonView({
    range: firstValue(search.range),
    tab: firstValue(search.tab),
    metric: firstValue(search.metric),
    sort: firstValue(search.sort),
    dir: firstValue(search.dir),
  });
  const requestedQuery = REQUEST_KEYS.flatMap((key) => {
    const value = rawSearch[key];
    return value === undefined
      ? []
      : [`${key}=${encodeURIComponent(Array.isArray(value) ? value.join(',') : value)}`];
  }).join('&');
  return {
    view,
    canonicalQuery: personViewQuery(view),
    requestedQuery: requestedQuery ? `?${requestedQuery}` : '',
  };
}

const PERSON_PATH = /^\/r\/[^/]+\/[^/]+\/people\/[^/]+$/;

/**
 * The canonical URL of a person page request whose query is not canonical, or null when it is fine
 * or is not a person page. The proxy redirects to it before anything streams.
 */
export function canonicalPersonRedirect(pathname: string, search: SearchParams): string | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (!PERSON_PATH.test(trimmed)) return null;
  const { canonicalQuery, requestedQuery } = parsePersonView(search);
  return requestedQuery === canonicalQuery ? null : `${trimmed}${canonicalQuery}`;
}
