import { describe, expect, test } from 'vitest';
import { computeIssueCredits, type IssueInput, issueWeight } from './issues';

const DAY = 24 * 60 * 60 * 1000;
const MERGED = Date.UTC(2026, 0, 10);

const issue = (over: Partial<IssueInput> = {}): IssueInput => ({
  number: 7,
  state: 'closed',
  stateReason: 'completed',
  closedAt: MERGED,
  commentCount: 0,
  reactionCount: 0,
  participantCount: 1,
  ...over,
});

describe('issueWeight', () => {
  test.each([
    [{ commentCount: 0, reactionCount: 0, participantCount: 1 }, 1],
    [{ commentCount: 0, reactionCount: 0, participantCount: 0 }, 1],
    [{ commentCount: 1, reactionCount: 0, participantCount: 1 }, 2],
    [{ commentCount: 2, reactionCount: 1, participantCount: 1 }, 3],
    [{ commentCount: 30, reactionCount: 0, participantCount: 2 }, 5],
    [{ commentCount: 1000, reactionCount: 1000, participantCount: 50 }, 5],
  ])('%j -> %f', (input, expected) => {
    expect(issueWeight(input)).toBeCloseTo(expected, 12);
  });

  test('log2 growth: engagement 5 weighs 1 + log2(6)', () => {
    expect(issueWeight({ commentCount: 2, reactionCount: 1, participantCount: 3 })).toBeCloseTo(
      1 + Math.log2(6),
      12,
    );
  });
});

describe('computeIssueCredits', () => {
  const pr = (
    number: number,
    mergedAt: number,
    credits: number[],
    issueNumbers: number[] = [7],
  ) => ({
    number,
    mergedAt,
    credits,
    issueNumbers,
  });

  test('credits every person of the merged PR with the issue and its weight', () => {
    const result = computeIssueCredits(
      [pr(1, MERGED, [3, 1])],
      new Map([[7, issue({ commentCount: 1 })]]),
    );
    expect(result).toEqual([
      { personId: 1, issueNumber: 7, prNumber: 1, mergedAt: MERGED, weight: 2 },
      { personId: 3, issueNumber: 7, prNumber: 1, mergedAt: MERGED, weight: 2 },
    ]);
  });

  test.each([
    ['open', issue({ state: 'open', closedAt: null })],
    ['not planned', issue({ stateReason: 'not_planned' })],
    ['closed long before the merge', issue({ closedAt: MERGED - DAY - 1 })],
    ['no close time', issue({ closedAt: null })],
  ])('an issue that is %s does not count', (_, state) => {
    expect(computeIssueCredits([pr(1, MERGED, [1])], new Map([[7, state]]))).toEqual([]);
  });

  test('closing up to one day before the merge still counts; after the merge as well', () => {
    for (const closedAt of [MERGED - DAY, MERGED + 3 * DAY]) {
      expect(
        computeIssueCredits([pr(1, MERGED, [1])], new Map([[7, issue({ closedAt })]])),
      ).toHaveLength(1);
    }
  });

  test('a state reason other than not_planned (or none) counts', () => {
    for (const stateReason of [null, 'reopened', 'completed']) {
      expect(
        computeIssueCredits([pr(1, MERGED, [1])], new Map([[7, issue({ stateReason })]])),
      ).toHaveLength(1);
    }
  });

  test('an issue counts once per person; the earliest PR wins for bucketing', () => {
    const result = computeIssueCredits(
      [pr(9, MERGED + DAY, [1, 2]), pr(4, MERGED, [1])],
      new Map([[7, issue({ closedAt: MERGED + DAY })]]),
    );
    expect(result).toEqual([
      { personId: 1, issueNumber: 7, prNumber: 4, mergedAt: MERGED, weight: 1 },
      { personId: 2, issueNumber: 7, prNumber: 9, mergedAt: MERGED + DAY, weight: 1 },
    ]);
  });

  test('unknown issues are ignored', () => {
    expect(computeIssueCredits([pr(1, MERGED, [1], [99])], new Map())).toEqual([]);
  });
});
