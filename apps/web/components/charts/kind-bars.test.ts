import { describe, expect, test } from 'vitest';
import { buildKindBars, summarizeKinds, topKinds } from './kind-bars';

describe('buildKindBars', () => {
  test('one bar per kind with PRs, widest first, relative to the largest', () => {
    const bars = buildKindBars([
      { kind: 'fix', count: 2 },
      { kind: 'feat', count: 4 },
      { kind: 'docs', count: 0 },
      { kind: 'chore', count: 2 },
    ]);
    expect(bars).toEqual([
      { kind: 'feat', count: 4, percent: 100 },
      { kind: 'chore', count: 2, percent: 50 },
      { kind: 'fix', count: 2, percent: 50 },
    ]);
  });

  test('a tiny count keeps a visible sliver, and nothing gives no bars', () => {
    expect(
      buildKindBars([
        { kind: 'a', count: 1 },
        { kind: 'b', count: 1000 },
      ])[1]?.percent,
    ).toBe(2);
    expect(buildKindBars([])).toEqual([]);
  });

  test('summary says the totals in words', () => {
    expect(
      summarizeKinds(
        buildKindBars([
          { kind: 'feat', count: 3 },
          { kind: 'fix', count: 1 },
        ]),
      ),
    ).toBe('4 merged PRs by kind: 3 feat, 1 fix.');
    expect(summarizeKinds([])).toBe('No merged PRs.');
    expect(summarizeKinds(buildKindBars([{ kind: 'fix', count: 1 }]))).toBe(
      '1 merged PR by kind: 1 fix.',
    );
  });
});

describe('topKinds', () => {
  const all = [
    { kind: 'feat', count: 5 },
    { kind: 'fix', count: 4 },
    { kind: 'refactor', count: 3 },
    { kind: 'chore', count: 2 },
    { kind: 'docs', count: 1 },
    { kind: 'perf', count: 1 },
    { kind: 'test', count: 1 },
    { kind: 'other', count: 2 },
  ];

  test('keeps the biggest kinds and adds the rest up as other, losing nothing', () => {
    const shown = topKinds(all, 4);
    expect(shown.map((entry) => entry.kind)).toEqual(['feat', 'fix', 'refactor', 'chore', 'other']);
    expect(shown.find((entry) => entry.kind === 'other')?.count).toBe(5);
    expect(shown.reduce((total, entry) => total + entry.count, 0)).toBe(19);
  });

  test('returns the kinds unchanged when they fit', () => {
    const few = [
      { kind: 'feat', count: 2 },
      { kind: 'fix', count: 1 },
    ];
    expect(topKinds(few, 4)).toEqual(few);
    expect(topKinds([], 4)).toEqual([]);
  });

  test('a kind of its own called other counts toward the limit and is not doubled', () => {
    const shown = topKinds(
      [
        { kind: 'feat', count: 3 },
        { kind: 'fix', count: 2 },
        { kind: 'other', count: 1 },
      ],
      3,
    );
    expect(shown.map((entry) => entry.kind)).toEqual(['feat', 'fix', 'other']);
  });
});
