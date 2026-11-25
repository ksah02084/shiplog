import { AppError, type Clock } from '@shiplog/core';

/** Added to the reset time so a delayed job resumes after GitHub has actually refilled the budget. */
export const RESET_SLACK_MS = 5_000;

/** A secondary-limit `retry-after` up to this many seconds is waited out once; longer is delayed. */
export const MAX_INLINE_WAIT_SECONDS = 60;

export interface RateBudget {
  remaining: number;
  resetAt: Date;
}

/** GraphQL `rateLimit` object, requested in every query (ARCHITECTURE §7). */
export interface GraphqlRateLimit extends RateBudget {
  cost: number;
}

export interface GovernorSnapshot {
  budgets: Readonly<Record<string, RateBudget>>;
  /** Sum of the `rateLimit.cost` of every GraphQL response observed so far. */
  graphqlCostSpent: number;
  lastGraphqlCost: number | null;
}

export interface Governor {
  /**
   * Throws a retryable `GITHUB_RATE_LIMITED` (with `retryAt`) when the known budget of `resource`
   * cannot cover `estimatedCost` while keeping the reserve. Never sleeps.
   */
  check(resource: string, estimatedCost: number): void;
  /** Records the `x-ratelimit-*` headers of any REST or GraphQL HTTP response. */
  observeHeaders(headers: { get(name: string): string | null }): void;
  /** Records the `rateLimit` field of a GraphQL response. */
  observeGraphql(rateLimit: GraphqlRateLimit): void;
  snapshot(): GovernorSnapshot;
}

/** When to retry after `resetAt`, with slack. */
export function retryAtAfterReset(resetAt: Date): Date {
  return new Date(resetAt.getTime() + RESET_SLACK_MS);
}

/**
 * Decides whether a call fits the budget. Returns the earliest retry time when
 * `remaining - estimatedCost < reserve` and the window has not reset yet, otherwise null.
 */
export function budgetBlockedUntil(
  budget: RateBudget | undefined,
  estimatedCost: number,
  reserve: number,
  now: Date,
): Date | null {
  if (!budget || now.getTime() >= budget.resetAt.getTime()) return null;
  if (budget.remaining - estimatedCost >= reserve) return null;
  return retryAtAfterReset(budget.resetAt);
}

/** A secondary limit is waited out once when short, and otherwise surfaced as a delayed job. */
export function secondaryLimitAction(
  retryAfterSeconds: number,
  retryCount: number,
): 'wait' | 'delay' {
  return retryCount === 0 && retryAfterSeconds <= MAX_INLINE_WAIT_SECONDS ? 'wait' : 'delay';
}

/** Parses `x-ratelimit-*` headers; null when they are absent or malformed. */
export function parseRateHeaders(headers: {
  get(name: string): string | null;
}): { resource: string; budget: RateBudget } | null {
  const remaining = Number.parseInt(headers.get('x-ratelimit-remaining') ?? '', 10);
  const resetSeconds = Number.parseInt(headers.get('x-ratelimit-reset') ?? '', 10);
  if (!Number.isFinite(remaining) || !Number.isFinite(resetSeconds)) return null;
  return {
    resource: headers.get('x-ratelimit-resource') ?? 'core',
    budget: { remaining, resetAt: new Date(resetSeconds * 1000) },
  };
}

/** Stateful wrapper around the pure decisions: remembers the last budget per resource. */
export function createGovernor(opts: { reserve: number; clock: Clock }): Governor {
  const budgets = new Map<string, RateBudget>();
  let graphqlCostSpent = 0;
  let lastGraphqlCost: number | null = null;

  // Concurrent responses can arrive out of order; within one window the budget only shrinks.
  function remember(resource: string, budget: RateBudget): void {
    const known = budgets.get(resource);
    const isSameWindow = known?.resetAt.getTime() === budget.resetAt.getTime();
    const remaining =
      known && isSameWindow ? Math.min(known.remaining, budget.remaining) : budget.remaining;
    budgets.set(resource, { remaining, resetAt: budget.resetAt });
  }

  return {
    check(resource, estimatedCost) {
      const retryAt = budgetBlockedUntil(
        budgets.get(resource),
        estimatedCost,
        opts.reserve,
        opts.clock.now(),
      );
      if (retryAt === null) return;
      throw new AppError('GITHUB_RATE_LIMITED', `github ${resource} rate budget below reserve`, {
        retryAt,
        details: { resource, reserve: opts.reserve, estimatedCost },
      });
    },
    observeHeaders(headers) {
      const parsed = parseRateHeaders(headers);
      if (parsed) remember(parsed.resource, parsed.budget);
    },
    observeGraphql(rateLimit) {
      remember('graphql', rateLimit);
      graphqlCostSpent += rateLimit.cost;
      lastGraphqlCost = rateLimit.cost;
    },
    snapshot() {
      return { budgets: Object.fromEntries(budgets), graphqlCostSpent, lastGraphqlCost };
    },
  };
}
