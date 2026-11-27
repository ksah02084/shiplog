import { isAppError, isRangeParam, parseRepoUrl } from '@shiplog/core';
import { z } from 'zod';
import { SEARCH_QUERY_MAX } from './search-limits';

// Zod schemas for everything that enters the web app from a URL or a form (CONVENTIONS 5).
// Invalid view parameters fall back to defaults instead of producing an error page.

export const DEFAULT_RANGE = 'all';

export type SearchParams = Record<string, string | string[] | undefined>;

/** The first value of a repeated query parameter. */
function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const RangeSchema = z
  .string()
  .refine((value) => isRangeParam(value))
  .catch(DEFAULT_RANGE);
const TabSchema = z.enum(['overview', 'prs', 'reviews', 'areas']).catch('overview');
const SortDirSchema = z.enum(['asc', 'desc']).catch('desc');

export interface ViewParams {
  range: string;
  tab: 'overview' | 'prs' | 'reviews' | 'areas';
  dir: 'asc' | 'desc';
}

/** `range`, `tab` and `dir` from the query string, each falling back to its default. */
export function parseViewParams(search: SearchParams): ViewParams {
  return {
    range: RangeSchema.parse(firstValue(search.range) ?? DEFAULT_RANGE),
    tab: TabSchema.parse(firstValue(search.tab)),
    dir: SortDirSchema.parse(firstValue(search.dir)),
  };
}

/** A `sort` value restricted to a per-table allowlist; anything else yields `fallback`. */
export function parseSort<T extends string>(
  search: SearchParams,
  allowed: readonly [T, ...T[]],
  fallback: T,
): T {
  return z.enum(allowed).catch(fallback).parse(firstValue(search.sort));
}

const RunIdSchema = z.uuid();

/** A run id from a query string or path segment; null when it is not a UUID. */
export function parseRunId(value: string | string[] | undefined): string | null {
  const result = RunIdSchema.safeParse(firstValue(value));
  return result.success ? result.data : null;
}

/** What the landing form posts. The length cap bounds work in the URL parser. */
export const AnalyzeInputSchema = z.object({
  repo: z.string().trim().min(1).max(300),
});

/**
 * What the command menu's server action accepts: a query of bounded size, the repository the page
 * is in (or none), and the `range` the links should keep. Anything else is rejected before any
 * query runs.
 */
export const SearchInputSchema = z.object({
  scope: z
    .object({ owner: z.string().min(1).max(100), name: z.string().min(1).max(100) })
    .nullable(),
  q: z.string().max(SEARCH_QUERY_MAX),
  range: z.string().max(40).optional(),
});

/** A path segment as the user typed it: percent-decoded, or as is when that is malformed. */
export function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Validates the `:owner/:repo` path segments with the same rules as the landing form. Returns
 * null for anything that cannot be a GitHub repository name, so pages can answer 404.
 */
export function parseRepoParams(
  owner: string,
  repo: string,
): { owner: string; name: string } | null {
  const rawOwner = decodeSegment(owner);
  const rawName = decodeSegment(repo);
  // `parseRepoUrl` is lenient (it accepts `.git` suffixes and extra path); a path segment must
  // already be the plain name, so anything it rewrites is not a valid page address.
  if (rawOwner.includes('/') || rawName.includes('/')) return null;
  try {
    const parsed = parseRepoUrl(`${rawOwner}/${rawName}`);
    return parsed.owner === rawOwner && parsed.name === rawName
      ? { owner: parsed.owner, name: parsed.name }
      : null;
  } catch (error) {
    if (isAppError(error, 'INVALID_REPO_URL')) return null;
    throw error;
  }
}

export type { ListView, SortDirection, WeeklyMetricParam } from './list-view';
export {
  canonicalListRedirect,
  DASHBOARD_SORTS,
  DEFAULT_METRIC,
  defaultSortDir,
  PEOPLE_PAGE_SORTS,
  parseListView,
  sortParam,
  WEEKLY_METRICS,
} from './list-view';
