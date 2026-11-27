'use server';

import { type ErrorCode, userMessage } from '@shiplog/core';
import { isRangeParam } from '@shiplog/core/client';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { type AnalyzeFailure, analyzeRepoInput } from '../lib/analyze';
import { isNumberQuery } from '../lib/command-menu';
import { getWebConfig } from '../lib/config';
import { requestAnalysis, searchMenu } from '../lib/data';
import { getLogger } from '../lib/logger';
import { clientKey, createRateLimiter } from '../lib/rate-limit';
import { type SearchGroup, toSearchGroups } from '../lib/search-results';
import { parseRepoParams, SearchInputSchema } from '../lib/view-params';

/** `null` before the first submission. */
export type AnalyzeState = AnalyzeFailure | null;

/**
 * Server action behind the landing form and the retry / analyze buttons: posts a `repo` field,
 * then redirects to the progress page or dashboard. Returns the failure for inline display.
 */
export async function analyzeRepo(
  _previous: AnalyzeState,
  formData: FormData,
): Promise<AnalyzeState> {
  const outcome = await analyzeRepoInput(
    {
      request: requestAnalysis,
      logError: (fields, message) => getLogger().error(fields, message),
    },
    { repo: formData.get('repo') },
  );
  if (outcome.ok) redirect(outcome.redirectTo);
  return outcome;
}

/** What the command menu's search answers: groups of links, or why there are none. */
export type SearchResponse =
  | { ok: true; groups: SearchGroup[] }
  | {
      ok: false;
      code: Extract<ErrorCode, 'INVALID_INPUT' | 'RATE_LIMITED' | 'INTERNAL'>;
      message: string;
    };

// Anyone can call a server action, so the search is bounded: queries are size-limited by the
// schema, each client gets a budget per window and all clients together share a ceiling.
const searchLimiter = createRateLimiter({ perKeyLimit: 60, globalLimit: 600, windowMs: 10_000 });

const failure = (code: Extract<ErrorCode, 'INVALID_INPUT' | 'RATE_LIMITED' | 'INTERNAL'>) =>
  ({ ok: false, code, message: userMessage(code) }) as const;

/**
 * Server action behind the command menu (UI 6): `{ scope, q, range }` in, groups of
 * `{ label, detail, href }` out. Inside a repository (`scope`) the groups are its people, areas and
 * pull requests; elsewhere public repositories and people. The input is validated and size-limited,
 * calls are rate limited, and nothing of the query is logged or echoed back.
 */
export async function search(input: unknown): Promise<SearchResponse> {
  const parsed = SearchInputSchema.safeParse(input);
  const scope =
    parsed.success && parsed.data.scope
      ? parseRepoParams(parsed.data.scope.owner, parsed.data.scope.name)
      : null;
  if (!parsed.success || (parsed.data.scope !== null && scope === null)) {
    return failure('INVALID_INPUT');
  }
  const forwarded = (await headers()).get('x-forwarded-for');
  if (searchLimiter.check(clientKey(forwarded, getWebConfig().trustedProxyHops)) !== 'ok') {
    return failure('RATE_LIMITED');
  }
  const { q, range } = parsed.data;
  try {
    const result = await searchMenu({ scope, q });
    if (result === null) return { ok: true, groups: [] };
    return {
      ok: true,
      groups: toSearchGroups(result, {
        range: range !== undefined && isRangeParam(range) ? range : 'all',
        numeric: isNumberQuery(q),
      }),
    };
  } catch (error) {
    getLogger().error({ err: error, queryLength: q.length }, 'search failed');
    return failure('INTERNAL');
  }
}
