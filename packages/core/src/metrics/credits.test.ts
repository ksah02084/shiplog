import { describe, expect, test } from 'vitest';
import { computeCredits, computePrCredits, type PrCreditSet } from './credits';

const none = new Map<string, PrCreditSet>();
const commit = (authors: number[], sha = 'a'.repeat(40), subject = 'feat: x') => ({
  sha,
  subject,
  authors,
});

describe('computeCredits', () => {
  test('a single author gets the whole commit', () => {
    expect(computeCredits(commit([4]), none)).toEqual([{ personId: 4, share: 1 }]);
  });

  test('author and co-authors split 1/n, ordered by person id', () => {
    expect(computeCredits(commit([9, 2, 5]), none)).toEqual([
      { personId: 2, share: 1 / 3 },
      { personId: 5, share: 1 / 3 },
      { personId: 9, share: 1 / 3 },
    ]);
  });

  test('the same person under several emails counts once', () => {
    expect(computeCredits(commit([3, 3, 1]), none)).toEqual([
      { personId: 1, share: 0.5 },
      { personId: 3, share: 0.5 },
    ]);
  });

  test.each([1, 2, 3, 4, 5, 6, 7, 11])('shares of %i persons sum to 1', (n) => {
    const shares = computeCredits(commit(Array.from({ length: n }, (_, i) => i + 1)), none);
    expect(shares.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 12);
  });

  test('nobody to credit gives no shares', () => {
    expect(computeCredits(commit([]), none)).toEqual([]);
  });

  describe('squash landing', () => {
    const sha = 'b'.repeat(40);
    const landing = new Map([[sha, { prNumber: 7, persons: [5, 2] }]]);

    test('goes to the PR credited set, not to the merger who authored the commit', () => {
      expect(computeCredits(commit([9], sha, 'feat: add other (#7)'), landing)).toEqual([
        { personId: 2, share: 0.5 },
        { personId: 5, share: 0.5 },
      ]);
    });

    test('needs the (#N) suffix to name that PR', () => {
      expect(computeCredits(commit([9], sha, 'feat: add other (#8)'), landing)).toEqual([
        { personId: 9, share: 1 },
      ]);
      expect(computeCredits(commit([9], sha, 'feat: add other'), landing)).toEqual([
        { personId: 9, share: 1 },
      ]);
    });

    test('only the landing sha is affected', () => {
      expect(computeCredits(commit([9], 'c'.repeat(40), 'feat: x (#7)'), landing)).toEqual([
        { personId: 9, share: 1 },
      ]);
    });

    test('an empty PR credited set falls back to the commit authors', () => {
      const empty = new Map([[sha, { prNumber: 7, persons: [] }]]);
      expect(computeCredits(commit([9], sha, 'x (#7)'), empty)).toEqual([
        { personId: 9, share: 1 },
      ]);
    });
  });
});

describe('computePrCredits', () => {
  test('author, commit authors and trailer co-authors each once; author keeps its role', () => {
    expect(
      computePrCredits({
        authorPersonId: 4,
        commitAuthorPersonIds: [4, 6],
        trailerPersonIds: [7, 6],
      }),
    ).toEqual([
      { personId: 4, role: 'author' },
      { personId: 6, role: 'coauthor' },
      { personId: 7, role: 'coauthor' },
    ]);
  });

  test('a PR without an account author credits the others', () => {
    expect(
      computePrCredits({ authorPersonId: null, commitAuthorPersonIds: [3], trailerPersonIds: [] }),
    ).toEqual([{ personId: 3, role: 'coauthor' }]);
  });

  test('a PR with nothing else credits only its author', () => {
    expect(
      computePrCredits({ authorPersonId: 1, commitAuthorPersonIds: [], trailerPersonIds: [] }),
    ).toEqual([{ personId: 1, role: 'author' }]);
    expect(
      computePrCredits({ authorPersonId: null, commitAuthorPersonIds: [], trailerPersonIds: [] }),
    ).toEqual([]);
  });
});
