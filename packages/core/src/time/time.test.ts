import { describe, expect, test } from 'vitest';
import { isRangeParam, parseRange } from './range';
import { isoWeekStart, weeksBetween } from './weeks';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('isoWeekStart', () => {
  test.each([
    ['2026-12-28', '2026-12-28'], // Monday, ISO week 53 of 2026
    ['2027-01-03', '2026-12-28'], // Sunday of the same week
    ['2027-01-04', '2027-01-04'],
    ['2026-01-01', '2025-12-29'], // Thursday; week belongs to Monday in the previous year
    ['2024-02-29', '2024-02-26'],
    ['2026-11-15', '2026-11-09'], // Sunday
    ['2026-11-09', '2026-11-09'], // Monday
  ])('%s -> %s', (input, expected) => {
    expect(iso(isoWeekStart(d(input)))).toBe(expected);
  });

  test('drops the time of day and works in UTC', () => {
    expect(isoWeekStart(new Date('2026-11-15T23:59:59.999Z')).toISOString()).toBe(
      '2026-11-09T00:00:00.000Z',
    );
    expect(isoWeekStart(new Date('2026-11-16T00:00:00.000Z')).toISOString()).toBe(
      '2026-11-16T00:00:00.000Z',
    );
  });

  test('does not mutate its input', () => {
    const input = d('2026-11-15');
    isoWeekStart(input);
    expect(input.toISOString()).toBe('2026-11-15T00:00:00.000Z');
  });
});

describe('weeksBetween', () => {
  test.each([
    ['2026-12-28', '2027-01-03', 1],
    ['2026-12-28', '2027-01-04', 2],
    ['2026-01-05', '2026-01-05', 1],
    ['2026-12-27', '2026-12-28', 2],
    ['2025-12-29', '2027-01-04', 54],
  ])('%s .. %s = %i', (from, to, expected) => {
    expect(weeksBetween(d(from), d(to))).toBe(expected);
  });
});

describe('parseRange', () => {
  const asOf = new Date('2026-11-15T10:30:00.000Z'); // Sunday, week of 2026-11-09
  const bounds = (param: string | undefined, at = asOf) => {
    const range = parseRange(param, at);
    return range && [iso(range.fromWeek), iso(range.toWeek)];
  };

  test.each([undefined, 'all'])('%s means all time', (param) => {
    expect(parseRange(param, asOf)).toBeNull();
  });

  test.each([
    ['12m', ['2025-11-10', '2026-11-09']],
    ['6m', ['2026-05-11', '2026-11-09']],
    ['90d', ['2026-08-17', '2026-11-09']],
  ])('relative %s', (param, expected) => {
    expect(bounds(param)).toEqual(expected);
  });

  test('relative ranges anchor on asOf, not now', () => {
    expect(bounds('90d', d('2027-01-03'))).toEqual(['2026-10-05', '2026-12-28']);
  });

  test('month arithmetic clamps the day instead of overflowing', () => {
    expect(bounds('6m', d('2026-08-31'))?.[0]).toBe('2026-02-23'); // week of 2026-02-28
    expect(bounds('12m', d('2028-02-29'))?.[0]).toBe('2027-02-22'); // week of 2027-02-28
    expect(bounds('6m', d('2026-03-31'))?.[0]).toBe('2025-09-29'); // Sept 30 exists; no clamp needed
  });

  test('12m on a leap day', () => {
    expect(bounds('12m', d('2024-02-29'))).toEqual(['2023-02-27', '2024-02-26']);
  });

  test.each([
    ['2026-01..2026-03', ['2026-01-05', '2026-03-30']],
    ['2026-03..2026-03', ['2026-03-02', '2026-03-30']],
    ['2026-02..2026-02', ['2026-02-02', '2026-02-23']],
    ['2026-06..2026-06', ['2026-06-01', '2026-06-29']], // starts on a Monday
    ['2026-11..2026-12', ['2026-11-02', '2026-12-28']], // ISO week 53
    ['2025-12..2026-01', ['2025-12-01', '2026-01-26']],
    ['2024-12..2025-12', ['2024-12-02', '2025-12-29']],
  ])('months %s', (param, expected) => {
    expect(bounds(param)).toEqual(expected);
  });

  test('first Monday is on or after the first day (month starting Sunday)', () => {
    // 2026-02-01 is a Sunday; the first Monday is 2026-02-02.
    expect(bounds('2026-02..2026-03')?.[0]).toBe('2026-02-02');
  });

  test.each([
    '',
    'foo',
    '1y',
    '12M',
    '2026-13..2026-14',
    '2026-00..2026-02',
    '2026-03..2026-01',
    '2026-01..2025-12',
    '2026-1..2026-2',
    '2026-01',
    '2026-01..2026-02..2026-03',
    ' 2026-01..2026-02',
    '2026-01-01..2026-02-01',
    '1969-12..1970-02',
    '0000-01..2026-02',
  ])('invalid %j falls back to null', (param) => {
    expect(parseRange(param, asOf)).toBeNull();
  });
});

describe('isRangeParam', () => {
  test.each([
    ['all', true],
    ['12m', true],
    ['6m', true],
    ['90d', true],
    ['2026-01..2026-03', true],
    ['1970-01..1970-02', true],
    ['', false],
    ['1y', false],
    ['2026-03..2026-01', false],
    ['1969-12..1970-02', false],
  ])('%j -> %s', (param, expected) => {
    expect(isRangeParam(param)).toBe(expected);
  });
});
