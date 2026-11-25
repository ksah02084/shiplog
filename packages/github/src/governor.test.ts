import { isAppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import {
  budgetBlockedUntil,
  createGovernor,
  MAX_INLINE_WAIT_SECONDS,
  parseRateHeaders,
  RESET_SLACK_MS,
  secondaryLimitAction,
} from './governor';

const NOW = new Date('2025-01-01T00:00:00Z');
const RESET = new Date('2025-01-01T00:30:00Z');

describe('budgetBlockedUntil', () => {
  test('passes when the budget covers the cost plus the reserve', () => {
    expect(budgetBlockedUntil({ remaining: 300, resetAt: RESET }, 50, 250, NOW)).toBeNull();
  });

  test('blocks until reset + 5 s below the reserve', () => {
    const until = budgetBlockedUntil({ remaining: 299, resetAt: RESET }, 50, 250, NOW);
    expect(until).toEqual(new Date(RESET.getTime() + RESET_SLACK_MS));
  });

  test('passes when nothing is known, or the window already reset', () => {
    expect(budgetBlockedUntil(undefined, 1000, 250, NOW)).toBeNull();
    expect(budgetBlockedUntil({ remaining: 0, resetAt: NOW }, 1, 250, NOW)).toBeNull();
  });
});

describe('secondaryLimitAction', () => {
  test('waits once for short retry-after values', () => {
    expect(secondaryLimitAction(1, 0)).toBe('wait');
    expect(secondaryLimitAction(MAX_INLINE_WAIT_SECONDS, 0)).toBe('wait');
  });

  test('delays for long values and for repeats', () => {
    expect(secondaryLimitAction(MAX_INLINE_WAIT_SECONDS + 1, 0)).toBe('delay');
    expect(secondaryLimitAction(1, 1)).toBe('delay');
  });
});

describe('parseRateHeaders', () => {
  test('reads the x-ratelimit headers', () => {
    const headers = new Headers({
      'x-ratelimit-remaining': '42',
      'x-ratelimit-reset': '1735693800',
      'x-ratelimit-resource': 'graphql',
    });
    expect(parseRateHeaders(headers)).toEqual({
      resource: 'graphql',
      budget: { remaining: 42, resetAt: new Date(1735693800 * 1000) },
    });
  });

  test('defaults the resource to core and ignores missing or malformed headers', () => {
    const core = new Headers({ 'x-ratelimit-remaining': '1', 'x-ratelimit-reset': '10' });
    expect(parseRateHeaders(core)?.resource).toBe('core');
    expect(parseRateHeaders(new Headers())).toBeNull();
    expect(
      parseRateHeaders(new Headers({ 'x-ratelimit-remaining': 'x', 'x-ratelimit-reset': '1' })),
    ).toBeNull();
  });
});

describe('createGovernor', () => {
  const clock = { now: () => NOW };

  test('check throws a retryable GITHUB_RATE_LIMITED with retryAt, never sleeping', () => {
    const governor = createGovernor({ reserve: 250, clock });
    governor.observeGraphql({ cost: 5, remaining: 260, resetAt: RESET });
    expect(() => governor.check('graphql', 5)).not.toThrow();
    try {
      governor.check('graphql', 20);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error, 'GITHUB_RATE_LIMITED')).toBe(true);
      expect((error as { retryable: boolean }).retryable).toBe(true);
      expect((error as { retryAt: Date }).retryAt).toEqual(
        new Date(RESET.getTime() + RESET_SLACK_MS),
      );
    }
  });

  test('resources are independent', () => {
    const governor = createGovernor({ reserve: 250, clock });
    governor.observeGraphql({ cost: 1, remaining: 0, resetAt: RESET });
    expect(() => governor.check('core', 1)).not.toThrow();
    expect(() => governor.check('graphql', 1)).toThrow();
  });

  test('tracks the cost of every GraphQL response', () => {
    const governor = createGovernor({ reserve: 0, clock });
    governor.observeGraphql({ cost: 3, remaining: 100, resetAt: RESET });
    governor.observeGraphql({ cost: 20, remaining: 80, resetAt: RESET });
    expect(governor.snapshot()).toMatchObject({ graphqlCostSpent: 23, lastGraphqlCost: 20 });
  });

  test('within one window an out-of-order response cannot raise the budget', () => {
    const governor = createGovernor({ reserve: 0, clock });
    governor.observeGraphql({ cost: 1, remaining: 80, resetAt: RESET });
    governor.observeGraphql({ cost: 1, remaining: 90, resetAt: RESET });
    expect(governor.snapshot().budgets.graphql?.remaining).toBe(80);
    governor.observeGraphql({
      cost: 1,
      remaining: 5000,
      resetAt: new Date(RESET.getTime() + 3_600_000),
    });
    expect(governor.snapshot().budgets.graphql?.remaining).toBe(5000);
  });

  test('headers feed the same budgets', () => {
    const governor = createGovernor({ reserve: 10, clock });
    governor.observeHeaders(
      new Headers({
        'x-ratelimit-remaining': '5',
        'x-ratelimit-reset': String(RESET.getTime() / 1000),
      }),
    );
    expect(() => governor.check('core', 1)).toThrow();
  });
});
