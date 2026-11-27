import { AREA_SORTS, defaultAreaSortDir } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import {
  AREA_METRIC_VALUES,
  AREA_SORT_VALUES,
  areaSortDir,
  areaViewQuery,
  canonicalAreaRedirect,
  normalizeAreaView,
  parseAreaView,
} from './area-params';
import { WEEKLY_METRICS } from './view-params';

describe('allowlists', () => {
  test('match the read package, which stays the source of truth', () => {
    expect([...AREA_SORT_VALUES]).toEqual([...AREA_SORTS]);
    expect([...AREA_METRIC_VALUES]).toEqual([...WEEKLY_METRICS]);
    for (const sort of AREA_SORTS) expect(areaSortDir(sort), sort).toBe(defaultAreaSortDir(sort));
  });
});

describe('normalizeAreaView', () => {
  test('defaults', () => {
    expect(normalizeAreaView({})).toEqual({
      range: 'all',
      metric: 'prs',
      sort: null,
      dir: null,
      page: 1,
    });
  });

  test('invalid values fall back and the default sort and natural directions become null', () => {
    expect(
      normalizeAreaView({
        range: 'bogus',
        metric: 'x',
        sort: 'drop table',
        dir: 'sideways',
        page: '0',
      }),
    ).toEqual({ range: 'all', metric: 'prs', sort: null, dir: null, page: 1 });
    expect(normalizeAreaView({ sort: 'lines', dir: 'desc' })).toMatchObject({
      sort: null,
      dir: null,
    });
    expect(normalizeAreaView({ sort: 'name', dir: 'asc' })).toMatchObject({
      sort: 'name',
      dir: null,
    });
    expect(normalizeAreaView({ sort: 'name', dir: 'desc' })).toMatchObject({
      sort: 'name',
      dir: 'desc',
    });
  });

  test('inherited property names are not sorts', () => {
    expect(normalizeAreaView({ sort: 'constructor' }).sort).toBeNull();
    expect(normalizeAreaView({ sort: '__proto__' }).sort).toBeNull();
  });

  test('pages are positive integers of at most six digits', () => {
    expect(normalizeAreaView({ page: '7' }).page).toBe(7);
    expect(normalizeAreaView({ page: 12 }).page).toBe(12);
    expect(normalizeAreaView({ page: '-1' }).page).toBe(1);
    expect(normalizeAreaView({ page: '1.5' }).page).toBe(1);
    expect(normalizeAreaView({ page: '9999999' }).page).toBe(1);
  });
});

describe('areaViewQuery', () => {
  test('is the shortest query naming the view', () => {
    expect(areaViewQuery({})).toBe('');
    expect(areaViewQuery({ range: '12m', page: 2 })).toBe('?range=12m&page=2');
    expect(areaViewQuery({ range: '2026-01..2026-03', metric: 'lines', sort: 'files' })).toBe(
      '?range=2026-01..2026-03&metric=lines&sort=files',
    );
  });
});

describe('parseAreaView and canonicalAreaRedirect', () => {
  test('a canonical request is left alone', () => {
    expect(parseAreaView({ range: '6m' }).requestedQuery).toBe(
      parseAreaView({ range: '6m' }).canonicalQuery,
    );
    expect(canonicalAreaRedirect('/r/a/b/areas/docs', { range: '6m' })).toBeNull();
    expect(canonicalAreaRedirect('/r/a/b/areas', {})).toBeNull();
  });

  test('redirects to the canonical form, keeping the path as written', () => {
    expect(canonicalAreaRedirect('/r/a/b/areas/docs/', { range: 'all', page: '1' })).toBe(
      '/r/a/b/areas/docs',
    );
    expect(
      canonicalAreaRedirect('/r/a/b/areas/docs/100%25', { sort: 'lines', metric: 'commits' }),
    ).toBe('/r/a/b/areas/docs/100%25?metric=commits');
    expect(canonicalAreaRedirect('/r/a/b/areas', { from: '2026-01', to: '2026-03' })).toBe(
      '/r/a/b/areas?range=2026-01..2026-03',
    );
  });

  test('is null for other pages', () => {
    expect(canonicalAreaRedirect('/r/a/b', { range: 'bogus' })).toBeNull();
    expect(canonicalAreaRedirect('/r/a/b/people', {})).toBeNull();
  });
});
