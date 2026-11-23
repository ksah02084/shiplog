import { describe, expect, test } from 'vitest';
import { computeReviewMetrics, type ReviewPair } from './review-metrics';

const T = Date.UTC(2026, 0, 6);
const pair = (over: Partial<ReviewPair>): ReviewPair => ({
  reviewerId: 1,
  prNumber: 10,
  prAuthorId: 2,
  total: 1,
  hasSubstantive: false,
  hasApproval: false,
  firstSubstantiveAt: null,
  firstApprovalAt: null,
  ...over,
});
const substantive = (over: Partial<ReviewPair> = {}) =>
  pair({ hasSubstantive: true, firstSubstantiveAt: T, ...over });
const approval = (over: Partial<ReviewPair> = {}) =>
  pair({ hasApproval: true, firstApprovalAt: T + 1000, ...over });
const bots = new Set([8, 9]);
const isBot = (id: number) => bots.has(id);

describe('computeReviewMetrics', () => {
  test('counts per PR: substantive, approval-only and any review', () => {
    const { totals, events } = computeReviewMetrics(
      [
        substantive({
          prNumber: 10,
          prAuthorId: 2,
          total: 3,
          hasApproval: true,
          firstApprovalAt: T + 5,
        }),
        approval({ prNumber: 11, prAuthorId: 3 }),
        pair({ prNumber: 12, prAuthorId: 2, total: 2 }),
      ],
      isBot,
    );
    expect(totals.get(1)).toEqual({
      reviewsSubstantive: 1,
      reviewsApprovalOnly: 1,
      reviewsTotal: 6,
      prsReviewed: 3,
      authorsReviewed: 1,
    });
    expect(events).toEqual([
      { personId: 1, kind: 'substantive', at: T },
      { personId: 1, kind: 'approval_only', at: T + 1000 },
    ]);
  });

  test('a PR with a substantive review and an approval is substantive only', () => {
    const { totals } = computeReviewMetrics(
      [substantive({ hasApproval: true, firstApprovalAt: T })],
      isBot,
    );
    expect(totals.get(1)?.reviewsApprovalOnly).toBe(0);
  });

  test('reviews of own PRs and reviews by bots are ignored', () => {
    const { totals } = computeReviewMetrics(
      [substantive({ prAuthorId: 1 }), substantive({ reviewerId: 9 }), approval({ reviewerId: 8 })],
      isBot,
    );
    expect(totals.size).toBe(0);
  });

  test('authors reviewed: distinct, non-bot, substantive only', () => {
    const { totals } = computeReviewMetrics(
      [
        substantive({ prNumber: 1, prAuthorId: 2 }),
        substantive({ prNumber: 2, prAuthorId: 2 }),
        substantive({ prNumber: 3, prAuthorId: 3 }),
        substantive({ prNumber: 4, prAuthorId: 8 }),
        substantive({ prNumber: 5, prAuthorId: null }),
        approval({ prNumber: 6, prAuthorId: 4 }),
      ],
      isBot,
    );
    expect(totals.get(1)).toMatchObject({ reviewsSubstantive: 5, authorsReviewed: 2 });
  });
});
