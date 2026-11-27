import {
  defaultPersonSortDir,
  PERSON_AREAS_SORTS,
  PERSON_METRICS,
  PERSON_PRS_SORTS,
  PERSON_REVIEWS_SORTS,
  PERSON_TABS,
} from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import {
  canonicalPersonRedirect,
  normalizePersonView,
  PERSON_METRIC_VALUES,
  PERSON_TAB_SORTS,
  PERSON_TAB_VALUES,
  parsePersonView,
  personSortDir,
  personViewQuery,
} from './person-params';

describe('allowlists', () => {
  test('match the read package, which stays the source of truth', () => {
    expect([...PERSON_TAB_VALUES]).toEqual([...PERSON_TABS]);
    expect([...PERSON_METRIC_VALUES]).toEqual([...PERSON_METRICS]);
    expect([...PERSON_TAB_SORTS.prs]).toEqual([...PERSON_PRS_SORTS]);
    expect([...PERSON_TAB_SORTS.reviews]).toEqual([...PERSON_REVIEWS_SORTS]);
    expect([...PERSON_TAB_SORTS.areas]).toEqual([...PERSON_AREAS_SORTS]);
  });

  test('natural directions match the read package', () => {
    for (const sort of [...PERSON_PRS_SORTS, ...PERSON_REVIEWS_SORTS, ...PERSON_AREAS_SORTS]) {
      expect(personSortDir(sort), sort).toBe(defaultPersonSortDir(sort));
    }
  });
});

describe('normalizePersonView', () => {
  test('defaults', () => {
    expect(normalizePersonView({})).toEqual({
      range: 'all',
      tab: 'overview',
      metric: 'prs',
      sort: null,
      dir: null,
    });
  });

  test('invalid values fall back to defaults', () => {
    const view = normalizePersonView({ range: 'nope', tab: 'x', metric: 'lines', sort: 'merged' });
    expect(view).toMatchObject({ range: 'all', tab: 'overview', metric: 'prs', sort: null });
  });

  test('the overview keeps only the metric; table tabs keep only sort and direction', () => {
    expect(
      normalizePersonView({ tab: 'overview', metric: 'reviews', sort: 'number' }),
    ).toMatchObject({ metric: 'reviews', sort: null, dir: null });
    expect(
      normalizePersonView({ tab: 'prs', metric: 'reviews', sort: 'number', dir: 'asc' }),
    ).toEqual({ range: 'all', tab: 'prs', metric: 'prs', sort: 'number', dir: 'asc' });
  });

  test('a sort that is not on the tab allowlist is dropped, and the default sort and natural direction are implied', () => {
    expect(normalizePersonView({ tab: 'prs', sort: 'date' }).sort).toBeNull();
    expect(normalizePersonView({ tab: 'prs', sort: 'merged' }).sort).toBeNull();
    expect(normalizePersonView({ tab: 'prs', dir: 'desc' }).dir).toBeNull();
    expect(normalizePersonView({ tab: 'prs', dir: 'asc' }).dir).toBe('asc');
    // `author` is natural ascending, so `asc` is implied and `desc` is the deviation.
    expect(normalizePersonView({ tab: 'reviews', sort: 'author', dir: 'asc' }).dir).toBeNull();
    expect(normalizePersonView({ tab: 'reviews', sort: 'author', dir: 'desc' }).dir).toBe('desc');
  });
});

describe('personViewQuery', () => {
  test('is the shortest query naming the view, in a fixed order', () => {
    expect(personViewQuery({})).toBe('');
    expect(personViewQuery({ range: 'all', tab: 'overview', metric: 'prs' })).toBe('');
    expect(personViewQuery({ range: '90d', tab: 'prs', sort: 'lines', dir: 'asc' })).toBe(
      '?range=90d&tab=prs&sort=lines&dir=asc',
    );
    expect(personViewQuery({ metric: 'commits' })).toBe('?metric=commits');
    // The metric means nothing on a table tab, a sort nothing on the overview.
    expect(personViewQuery({ tab: 'reviews', metric: 'commits' })).toBe('?tab=reviews');
    expect(personViewQuery({ sort: 'lines', dir: 'asc' })).toBe('');
    expect(personViewQuery({ range: '2026-01..2026-03' })).toBe('?range=2026-01..2026-03');
  });
});

describe('parsePersonView and the proxy redirect', () => {
  test('a canonical request needs no redirect', () => {
    expect(canonicalPersonRedirect('/r/a/b/people/ada', {})).toBeNull();
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { tab: 'prs', range: '6m' })).toBeNull();
    expect(parsePersonView({ range: '6m', tab: 'areas', sort: 'area' }).canonicalQuery).toBe(
      '?range=6m&tab=areas&sort=area',
    );
  });

  test('redundant and invalid parameters are canonicalized', () => {
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { tab: 'overview' })).toBe(
      '/r/a/b/people/ada',
    );
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { range: 'all', metric: 'prs' })).toBe(
      '/r/a/b/people/ada',
    );
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { tab: 'prs', metric: 'commits' })).toBe(
      '/r/a/b/people/ada?tab=prs',
    );
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { tab: 'bogus' })).toBe(
      '/r/a/b/people/ada',
    );
    expect(canonicalPersonRedirect('/r/a/b/people/ada/', { range: 'junk' })).toBe(
      '/r/a/b/people/ada',
    );
  });

  test('other pages and unknown parameters are left alone', () => {
    expect(canonicalPersonRedirect('/r/a/b/people', { range: 'all' })).toBeNull();
    expect(canonicalPersonRedirect('/r/a/b', { tab: 'x' })).toBeNull();
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { utm: 'x' })).toBeNull();
  });
});

describe('the no-JavaScript month pair', () => {
  test('from and to redirect to a canonical range on a person page', () => {
    expect(
      canonicalPersonRedirect('/r/a/b/people/ada', { from: '2026-01', to: '2026-02', tab: 'prs' }),
    ).toBe('/r/a/b/people/ada?range=2026-01..2026-02&tab=prs');
  });

  test('an invalid pair redirects to the clean URL', () => {
    expect(canonicalPersonRedirect('/r/a/b/people/ada', { from: '2026-05', to: '2026-02' })).toBe(
      '/r/a/b/people/ada',
    );
  });
});
