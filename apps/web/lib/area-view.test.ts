import type { AreaOwnership } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import {
  describeFileClasses,
  listedLines,
  pageWindow,
  toAreaWeeklyBarsData,
  toOwnershipBarInput,
} from './area-view';

const ownership: AreaOwnership = {
  totalLines: 1000,
  attributedLines: 800,
  unattributedLines: 200,
  coverage: 0.8,
  owners: [
    {
      personId: 1,
      identity: 'ada',
      displayName: 'Ada',
      isUnlinked: false,
      survivingLines: 500,
      share: 0.5,
      lastAt: new Date('2026-01-01T00:00:00Z'),
    },
    {
      personId: 2,
      identity: '~2',
      displayName: 'Unlinked',
      isUnlinked: true,
      survivingLines: 100,
      share: 0.1,
      lastAt: new Date('2026-01-01T00:00:00Z'),
    },
  ],
  otherPeople: { count: 2, lines: 150 },
  bots: { count: 1, lines: 50 },
};

describe('toOwnershipBarInput', () => {
  test('owners take the slot of the run, anyone else has none', () => {
    const input = toOwnershipBarInput(ownership, [
      { personId: 1, slot: 1, identity: 'ada', displayName: 'Ada' },
    ]);
    expect(input.owners.map((owner) => [owner.name, owner.slot])).toEqual([
      ['Ada', 1],
      ['Unlinked', null],
    ]);
    expect(input.unattributedLines).toBe(200);
    expect(input.otherPeople).toEqual({ count: 2, lines: 150 });
  });
});

describe('listedLines', () => {
  test('the rows of the owners table add up to the attributed lines', () => {
    expect(listedLines(ownership)).toBe(ownership.attributedLines);
  });
});

describe('toAreaWeeklyBarsData', () => {
  test('keys others apart from people', () => {
    const data = toAreaWeeklyBarsData({
      weeks: ['2026-01-05'],
      metric: 'prs',
      source: { kind: 'area' },
      series: [
        { personId: 1, name: 'Ada', slot: 1, values: [2] },
        { personId: null, name: 'Others', slot: null, values: [1] },
      ],
    });
    expect(data.series.map((series) => series.key)).toEqual(['1', 'others']);
    expect(data.metric).toBe('prs');
  });
});

describe('describeFileClasses', () => {
  test('lists classes with files, most first', () => {
    expect(describeFileClasses({ test: 2, source: 3, docs: 0 })).toBe('3 source · 2 test');
    expect(describeFileClasses({})).toBe('');
  });
});

describe('pageWindow', () => {
  test('counts pages and finds the neighbours', () => {
    expect(pageWindow({ total: 60, page: 2, pageSize: 25 })).toEqual({
      pages: 3,
      previous: 1,
      next: 3,
      first: 26,
      last: 50,
    });
    expect(pageWindow({ total: 60, page: 3, pageSize: 25 })).toMatchObject({
      next: null,
      first: 51,
      last: 60,
    });
    expect(pageWindow({ total: 0, page: 1, pageSize: 25 })).toEqual({
      pages: 1,
      previous: null,
      next: null,
      first: 0,
      last: 0,
    });
  });
});
