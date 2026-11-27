import { isRangeParam } from '@shiplog/core/client';
import { describe, expect, test } from 'vitest';
import { monthRange, rangeHref, splitMonthRange, withMonthPair } from './range-href';

describe('rangeHref', () => {
  test('all is the default and leaves the URL clean', () => {
    expect(rangeHref('/r/a/b', 'all', {})).toBe('/r/a/b');
  });

  test('keeps the other view parameters in a fixed order', () => {
    expect(rangeHref('/r/a/b', '90d', { dir: 'asc', sort: 'commits', metric: 'lines' })).toBe(
      '/r/a/b?range=90d&metric=lines&sort=commits&dir=asc',
    );
    expect(rangeHref('/r/a/b', 'all', { sort: 'name' })).toBe('/r/a/b?sort=name');
  });

  test('drops parameters equal to their default, so a preset link never redirects', () => {
    expect(rangeHref('/r/a/b', '6m', { metric: 'prs', sort: 'prs_merged' })).toBe(
      '/r/a/b?range=6m',
    );
    expect(rangeHref('/r/a/b', 'all', { metric: 'prs' })).toBe('/r/a/b');
  });

  test('keeps the person tab and drops the default tab', () => {
    expect(rangeHref('/r/a/b/people/x', '90d', { tab: 'prs', sort: 'lines' })).toBe(
      '/r/a/b/people/x?range=90d&tab=prs&sort=lines',
    );
    expect(rangeHref('/r/a/b/people/x', '90d', { tab: 'overview' })).toBe(
      '/r/a/b/people/x?range=90d',
    );
  });

  test('month ranges are encoded safely', () => {
    expect(rangeHref('/r/a/b', '2026-01..2026-03', {})).toBe('/r/a/b?range=2026-01..2026-03');
  });
});

describe('month ranges', () => {
  test('two months make a valid range param', () => {
    const range = monthRange('2026-01', '2026-03');
    expect(range).toBe('2026-01..2026-03');
    expect(isRangeParam(range ?? '')).toBe(true);
  });

  test('a missing month yields null; a reversed pair is left to isRangeParam', () => {
    expect(monthRange('', '2026-03')).toBeNull();
    expect(monthRange('2026-03', '')).toBeNull();
    expect(isRangeParam(monthRange('2026-05', '2026-03') ?? '')).toBe(false);
  });

  test('splits a month range back into its inputs', () => {
    expect(splitMonthRange('2026-01..2026-03')).toEqual({ from: '2026-01', to: '2026-03' });
    expect(splitMonthRange('90d')).toBeNull();
  });
});

describe('withMonthPair', () => {
  test('a valid pair becomes range and keeps the other parameters', () => {
    expect(withMonthPair({ from: '2026-01', to: '2026-02', sort: 'name' })).toEqual({
      range: '2026-01..2026-02',
      sort: 'name',
    });
  });

  test('an invalid pair is dropped and nothing is echoed', () => {
    for (const pair of [
      { from: '2026-05', to: '2026-02' },
      { from: '2026-13', to: '2026-14' },
      { from: '1969-01', to: '1970-01' },
      { from: 'x', to: '2026-02' },
      { from: '2026-01' },
    ]) {
      expect(withMonthPair({ ...pair, range: '6m' })).toEqual({ range: '6m' });
    }
  });

  test('a query without the pair is returned as is', () => {
    const search = { range: '12m' };
    expect(withMonthPair(search)).toBe(search);
  });
});
