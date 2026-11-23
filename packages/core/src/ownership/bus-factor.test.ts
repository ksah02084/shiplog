import { describe, expect, test } from 'vitest';
import {
  busFactor,
  ORPHANED_AFTER_DAYS,
  type OwnerLines,
  rankOwners,
  riskFor,
  SINGLE_OWNER_MIN_LINES,
} from './bus-factor';
import { ownershipCoverage, shareOf, survivalRate } from './survival';

const owners = (...lines: number[]): OwnerLines[] =>
  lines.map((value, index) => ({ personId: index + 1, lines: value }));

describe('rankOwners', () => {
  test('orders by lines, breaks ties by person id and drops empty owners', () => {
    expect(
      rankOwners([
        { personId: 7, lines: 5 },
        { personId: 3, lines: 5 },
        { personId: 9, lines: 0 },
        { personId: 2, lines: 8 },
      ]),
    ).toEqual([
      { personId: 2, lines: 8 },
      { personId: 3, lines: 5 },
      { personId: 7, lines: 5 },
    ]);
  });
});

describe('busFactor', () => {
  test.each([
    ['60/40', [60, 40], 1],
    ['25/25/25/25', [25, 25, 25, 25], 2],
    ['34/33/33', [34, 33, 33], 2],
    ['exactly half is enough', [50, 30, 20], 1],
    ['just below half needs a second owner', [49, 30, 21], 2],
    ['one owner', [10], 1],
    ['even split of five', [20, 20, 20, 20, 20], 3],
    ['long tail', [10, 10, 10, 10, 10, 10, 10, 10, 10, 10], 5],
    ['fractional shares (co-authored lines)', [2.5, 2.5, 2.5, 2.5], 2],
    ['thirds add up to half within rounding', [1 / 3, 1 / 3, 1 / 3, 1 / 2], 2],
  ])('%s', (_name, lines, expected) => {
    expect(busFactor(rankOwners(owners(...lines)))).toBe(expected);
  });

  test('is null when nobody owns a line', () => {
    expect(busFactor([])).toBeNull();
    expect(busFactor(rankOwners(owners(0, 0)))).toBeNull();
  });
});

const DAY = 24 * 60 * 60 * 1000;
const AS_OF = new Date('2025-01-01T00:00:00Z');
const ago = (days: number): number => AS_OF.getTime() - days * DAY;

describe('riskFor', () => {
  test('constants follow METRICS 7.2', () => {
    expect(ORPHANED_AFTER_DAYS).toBe(180);
    expect(SINGLE_OWNER_MIN_LINES).toBe(200);
  });

  test.each([
    ['single owner of a big module', 1, 200, [ago(1)], 'single_owner'],
    ['a module under 200 lines is never single_owner', 1, 199, [ago(1)], 'none'],
    ['two owners are not single_owner', 2, 5000, [ago(1), ago(1)], 'none'],
    ['orphaned when the only top owner left', 1, 500, [ago(181)], 'orphaned'],
    ['orphaned wins over single_owner', 1, 500, [ago(400)], 'orphaned'],
    ['exactly 180 days is not yet inactive', 1, 500, [ago(180)], 'single_owner'],
    ['orphaned needs every top owner gone', 2, 500, [ago(300), ago(10)], 'none'],
    ['orphaned when all top owners are gone', 2, 500, [ago(300), ago(200)], 'orphaned'],
    ['small modules can be orphaned', 1, 10, [ago(300)], 'orphaned'],
    ['unknown activity is not treated as gone', 1, 500, [null], 'single_owner'],
    ['no owners at all', null, 500, [], 'none'],
  ])('%s', (_name, bus, ownershipLines, last, expected) => {
    expect(riskFor({ busFactor: bus, ownershipLines, topOwnersLastActiveAt: last }, AS_OF)).toBe(
      expected,
    );
  });
});

describe('survival helpers', () => {
  test('survivalRate is capped at 1 and null below 50 lines', () => {
    expect(survivalRate(30, 100)).toBe(0.3);
    expect(survivalRate(120, 100)).toBe(1);
    expect(survivalRate(49, 49.5)).toBeNull();
    expect(survivalRate(25, 50)).toBe(0.5);
    expect(survivalRate(0, 0)).toBeNull();
  });

  test('shareOf and ownershipCoverage handle empty totals', () => {
    expect(shareOf(5, 0)).toBe(0);
    expect(shareOf(1, 4)).toBe(0.25);
    expect(ownershipCoverage(0, 0)).toBe(1);
    expect(ownershipCoverage(38, 100)).toBe(0.38);
    expect(ownershipCoverage(101, 100)).toBe(1);
  });
});
