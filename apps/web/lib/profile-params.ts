import { isRangeParam } from '@shiplog/core/client';
import { withMonthPair } from './range-href';
import type { SearchParams } from './view-params';

// The query of the cross-repository profile `/u/:login` (UI 3): only `range`. Like
// `person-params.ts` it has no server-only imports, so the proxy can answer a non-canonical query
// with a real redirect before anything streams.

const DEFAULT_RANGE = 'all';
const REQUEST_KEYS = ['range', 'from', 'to'] as const;

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Parses a profile request. `canonicalQuery` names the view as shortly as possible (nothing for
 * `all`, an invalid range falls back to it) and `requestedQuery` is what was sent; they differ
 * when the request should be redirected, so one view has one URL.
 */
export function parseProfileView(rawSearch: SearchParams): {
  range: string;
  canonicalQuery: string;
  requestedQuery: string;
} {
  const requested = firstValue(withMonthPair(rawSearch).range);
  const range = requested !== undefined && isRangeParam(requested) ? requested : DEFAULT_RANGE;
  const requestedQuery = REQUEST_KEYS.flatMap((key) => {
    const value = rawSearch[key];
    return value === undefined
      ? []
      : [`${key}=${encodeURIComponent(Array.isArray(value) ? value.join(',') : value)}`];
  }).join('&');
  return {
    range,
    canonicalQuery: range === DEFAULT_RANGE ? '' : `?range=${encodeURIComponent(range)}`,
    requestedQuery: requestedQuery ? `?${requestedQuery}` : '',
  };
}

const PROFILE_PATH = /^\/u\/[^/]+$/;

/** The canonical URL of a profile request whose query is not canonical, or null. */
export function canonicalProfileRedirect(pathname: string, search: SearchParams): string | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (!PROFILE_PATH.test(trimmed)) return null;
  const { canonicalQuery, requestedQuery } = parseProfileView(search);
  return requestedQuery === canonicalQuery ? null : `${trimmed}${canonicalQuery}`;
}
