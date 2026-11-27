import { describe, expect, test } from 'vitest';
import { buildOwnershipBar, summarizeOwnershipBar } from './ownership-bar';

const base = {
  totalLines: 1000,
  owners: [
    { personId: 1, name: 'Ada', slot: 1, lines: 500 },
    { personId: 2, name: 'Grace', slot: 2, lines: 200 },
    { personId: 9, name: 'Zed', slot: null, lines: 50 },
  ],
  otherPeople: { count: 3, lines: 30 },
  bots: { count: 1, lines: 20 },
  unattributedLines: 200,
};

describe('buildOwnershipBar', () => {
  test('named people first, then one Others segment, then lines nobody holds', () => {
    const bar = buildOwnershipBar(base);
    expect(bar.segments.map((segment) => [segment.key, segment.kind, segment.lines])).toEqual([
      ['person-1', 'person', 500],
      ['person-2', 'person', 200],
      // Zed has no slot, plus 30 lines of other people and 20 of bots.
      ['others', 'others', 100],
      ['unattributed', 'unattributed', 200],
    ]);
    expect(bar.segments.map((segment) => segment.slot)).toEqual([1, 2, null, null]);
  });

  test('shares are of the area lines and add up to one when everything is accounted for', () => {
    const bar = buildOwnershipBar(base);
    expect(bar.segments.map((segment) => segment.share)).toEqual([0.5, 0.2, 0.1, 0.2]);
    expect(bar.segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(1, 10);
  });

  test('a segment without lines is left out, and an empty area has no segments', () => {
    const bar = buildOwnershipBar({
      totalLines: 100,
      owners: [{ personId: 1, name: 'Ada', slot: 1, lines: 100 }],
      otherPeople: null,
      bots: null,
      unattributedLines: 0,
    });
    expect(bar.segments.map((segment) => segment.key)).toEqual(['person-1']);
    expect(
      buildOwnershipBar({
        totalLines: 0,
        owners: [],
        otherPeople: null,
        bots: null,
        unattributedLines: 0,
      }).segments,
    ).toEqual([]);
  });

  test('the bar never exceeds 100% even when the rows add up to more than the area', () => {
    const bar = buildOwnershipBar({ ...base, totalLines: 800, unattributedLines: 0 });
    expect(bar.totalLines).toBe(800);
    expect(bar.segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(1, 10);
  });

  test('a slot outside 1-7 is treated as an Other', () => {
    const bar = buildOwnershipBar({
      totalLines: 10,
      owners: [{ personId: 1, name: 'Ada', slot: 8, lines: 10 }],
      otherPeople: null,
      bots: null,
      unattributedLines: 0,
    });
    expect(bar.segments.map((segment) => segment.kind)).toEqual(['others']);
  });

  test('labels are carried as plain text, never as markup', () => {
    const bar = buildOwnershipBar({
      totalLines: 10,
      owners: [{ personId: 1, name: '<img src=x onerror=alert(1)>', slot: 1, lines: 10 }],
      otherPeople: null,
      bots: null,
      unattributedLines: 0,
    });
    expect(bar.segments[0]?.label).toBe('<img src=x onerror=alert(1)>');
    expect(summarizeOwnershipBar(bar)).toContain('<img src=x onerror=alert(1)> 100%');
  });
});

describe('summarizeOwnershipBar', () => {
  test('says the lines and every share', () => {
    expect(summarizeOwnershipBar(buildOwnershipBar(base))).toBe(
      'Ownership of 1,000 lines: Ada 50%, Grace 20%, Others 10%, Not attributed 20%.',
    );
  });

  test('an area without lines says so', () => {
    expect(summarizeOwnershipBar({ segments: [], totalLines: 0 })).toBe(
      'This area has no source or test lines.',
    );
  });
});
