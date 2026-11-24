import { describe, expect, test } from 'vitest';
import { keepCitedClaims } from './person-overview';
import type { PersonNarrative } from './person-types';

const META = {
  promptVersion: 'person-narrative@1',
  provider: 'seed',
  model: 'm',
  servedModel: null,
  claimsTotal: 4,
  claimsDropped: 0,
  generatedAt: new Date('2026-03-02T00:00:00Z'),
};

const narrative = (over: Partial<PersonNarrative>): PersonNarrative => ({
  headline: { text: 'Headline', prs: [1] },
  themes: [{ title: 'T', description: 'D', prs: [1, 2] }],
  notable: [{ claim: 'C', prs: [3] }],
  ...META,
  ...over,
});

describe('keepCitedClaims', () => {
  test('keeps a claim whose citations are all credited', () => {
    const kept = keepCitedClaims(narrative({}), new Set([1, 2, 3]));
    expect(kept?.headline?.prs).toEqual([1]);
    expect(kept?.themes[0]?.prs).toEqual([1, 2]);
    expect(kept?.notable[0]?.prs).toEqual([3]);
  });

  test('drops a claim with any uncredited citation, whole: it is not narrowed', () => {
    const dropped = keepCitedClaims(narrative({}), new Set([2, 3]));
    // The headline cites #1 (uncredited) and the theme cites #1 and #2: both go.
    expect(dropped?.headline).toBeNull();
    expect(dropped?.themes).toEqual([]);
    expect(dropped?.notable).toEqual([{ claim: 'C', prs: [3] }]);
    const partial = keepCitedClaims(narrative({}), new Set([1, 3]));
    expect(partial?.themes).toEqual([]);
    expect(partial?.headline?.prs).toEqual([1]);
  });

  test('drops a claim with no citation, and the narrative when nothing is left', () => {
    expect(keepCitedClaims(narrative({}), new Set([99]))).toBeNull();
    expect(
      keepCitedClaims(narrative({ headline: { text: 'No citation', prs: [] } }), new Set([1, 2, 3]))
        ?.headline,
    ).toBeNull();
  });

  test('keeps the generation facts', () => {
    expect(keepCitedClaims(narrative({}), new Set([1, 2, 3]))).toMatchObject(META);
  });
});
