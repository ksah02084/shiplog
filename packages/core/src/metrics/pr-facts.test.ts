import { describe, expect, test } from 'vitest';
import { buildPrFacts, landingCredits, type PrRecord } from './pr-facts';

const pr = (over: Partial<PrRecord>): PrRecord => ({
  number: 1,
  state: 'merged',
  title: 'feat: add x',
  labels: [],
  authorPersonId: 4,
  mergedAt: new Date('2026-01-05T00:00:00Z'),
  mergeCommitSha: 'a'.repeat(40),
  ...over,
});
const evidence = {
  commitAuthors: new Map([[1, [4, 6]]]),
  trailers: new Map([[1, [7]]]),
};

describe('buildPrFacts', () => {
  test('merged PRs get their kind and credited set', () => {
    const [fact] = buildPrFacts([pr({})], evidence);
    expect(fact).toEqual({
      number: 1,
      kind: 'feat',
      kindSource: 'conventional_title',
      credits: [
        { personId: 4, role: 'author' },
        { personId: 6, role: 'coauthor' },
        { personId: 7, role: 'coauthor' },
      ],
    });
  });

  test('open and closed PRs have a kind but no credits', () => {
    const facts = buildPrFacts(
      [pr({ number: 2, state: 'open', mergedAt: null, labels: ['bug'], title: 'Fix it' })],
      evidence,
    );
    expect(facts[0]).toMatchObject({ kind: 'fix', kindSource: 'label', credits: [] });
  });

  test('a merged state without a merge time is not credited', () => {
    expect(buildPrFacts([pr({ mergedAt: null })], evidence)[0]?.credits).toEqual([]);
  });
});

describe('landingCredits', () => {
  test('maps the merge commit sha of merged PRs to their credited persons', () => {
    const prs = [
      pr({}),
      pr({ number: 2, mergeCommitSha: 'b'.repeat(40), authorPersonId: 9 }),
      pr({ number: 3, state: 'open', mergeCommitSha: 'c'.repeat(40) }),
      pr({ number: 4, mergeCommitSha: null }),
    ];
    const landing = landingCredits(prs, buildPrFacts(prs, evidence));
    expect([...landing.keys()]).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
    expect(landing.get('a'.repeat(40))).toEqual({ prNumber: 1, persons: [4, 6, 7] });
    expect(landing.get('b'.repeat(40))).toEqual({ prNumber: 2, persons: [9] });
  });
});
