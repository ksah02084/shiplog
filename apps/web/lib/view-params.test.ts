import {
  DASHBOARD_PEOPLE_SORTS,
  PEOPLE_SORTS,
  defaultSortDir as readDefaultSortDir,
} from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import {
  canonicalListRedirect,
  DASHBOARD_SORTS,
  defaultSortDir,
  PEOPLE_PAGE_SORTS,
  parseListView,
  parseRepoParams,
  parseRunId,
  parseSort,
  parseViewParams,
} from './view-params';

describe('parseViewParams', () => {
  test('defaults', () => {
    expect(parseViewParams({})).toEqual({ range: 'all', tab: 'overview', dir: 'desc' });
  });

  test('valid values pass through', () => {
    expect(parseViewParams({ range: '6m', tab: 'prs', dir: 'asc' })).toEqual({
      range: '6m',
      tab: 'prs',
      dir: 'asc',
    });
    expect(parseViewParams({ range: '2026-01..2026-03' }).range).toBe('2026-01..2026-03');
  });

  test('invalid values fall back instead of failing', () => {
    expect(parseViewParams({ range: 'forever', tab: 'x', dir: 'sideways' })).toEqual({
      range: 'all',
      tab: 'overview',
      dir: 'desc',
    });
  });

  test('repeated parameters use the first value', () => {
    expect(parseViewParams({ range: ['90d', '6m'] }).range).toBe('90d');
  });
});

describe('parseSort', () => {
  test('only allowlisted columns are accepted', () => {
    const allowed = ['prs_merged', 'commits'] as const;
    expect(parseSort({ sort: 'commits' }, allowed, 'prs_merged')).toBe('commits');
    expect(parseSort({ sort: 'id; drop table' }, allowed, 'prs_merged')).toBe('prs_merged');
    expect(parseSort({}, allowed, 'prs_merged')).toBe('prs_merged');
  });
});

describe('parseRunId', () => {
  test('accepts UUIDs only', () => {
    expect(parseRunId('01900000-0000-7000-8000-000000000001')).toBe(
      '01900000-0000-7000-8000-000000000001',
    );
    expect(parseRunId('nope')).toBeNull();
    expect(parseRunId(undefined)).toBeNull();
    expect(parseRunId(['01900000-0000-7000-8000-000000000001'])).toBe(
      '01900000-0000-7000-8000-000000000001',
    );
  });
});

describe('parseRepoParams', () => {
  test('accepts plain owner and repository names', () => {
    expect(parseRepoParams('vercel', 'next.js')).toEqual({ owner: 'vercel', name: 'next.js' });
    expect(parseRepoParams('Acme-Inc', 'My_Repo')).toEqual({ owner: 'Acme-Inc', name: 'My_Repo' });
  });

  test('rejects names GitHub cannot have, and names the parser would rewrite', () => {
    expect(parseRepoParams('-bad', 'x')).toBeNull();
    expect(parseRepoParams('acme', '..')).toBeNull();
    expect(parseRepoParams('acme', 'repo.git')).toBeNull();
    expect(parseRepoParams('acme', 'a%2Fb')).toBeNull();
    expect(parseRepoParams('a%2Fb', 'c')).toBeNull();
    expect(parseRepoParams('acme', 'bad name')).toBeNull();
  });
});

describe('parseListView', () => {
  const parse = (search: Record<string, string | string[] | undefined>) =>
    parseListView(search, DASHBOARD_SORTS);

  test('no parameters is the canonical default view', () => {
    const { view, canonicalQuery, requestedQuery } = parse({});
    expect(view).toEqual({ range: 'all', metric: 'prs', sort: null, dir: null });
    expect(canonicalQuery).toBe('');
    expect(requestedQuery).toBe('');
  });

  test('valid values are kept and written in a fixed order', () => {
    const { view, canonicalQuery } = parse({
      dir: 'asc',
      sort: 'commits',
      metric: 'lines',
      range: '2026-01..2026-03',
    });
    expect(view).toEqual({
      range: '2026-01..2026-03',
      metric: 'lines',
      sort: 'commits',
      dir: 'asc',
    });
    expect(canonicalQuery).toBe('?range=2026-01..2026-03&metric=lines&sort=commits&dir=asc');
  });

  test('invalid values are dropped, so the request differs from its canonical form', () => {
    const parsed = parse({
      range: 'last-week',
      metric: 'pie',
      sort: 'drop table',
      dir: 'sideways',
    });
    expect(parsed.view).toEqual({ range: 'all', metric: 'prs', sort: null, dir: null });
    expect(parsed.canonicalQuery).toBe('');
    expect(parsed.requestedQuery).not.toBe(parsed.canonicalQuery);
  });

  test('defaults written out explicitly are canonicalized away', () => {
    expect(parse({ range: 'all' }).canonicalQuery).toBe('');
    expect(parse({ metric: 'prs' }).canonicalQuery).toBe('');
    // The natural direction of a column is implied; a name starts A-Z.
    expect(parse({ sort: 'commits', dir: 'desc' }).canonicalQuery).toBe('?sort=commits');
    expect(parse({ sort: 'name', dir: 'asc' }).canonicalQuery).toBe('?sort=name');
    expect(parse({ sort: 'name', dir: 'desc' }).canonicalQuery).toBe('?sort=name&dir=desc');
  });

  test('a direction alone applies to the default sort; the default sort itself is implied', () => {
    expect(parse({ dir: 'asc' }).canonicalQuery).toBe('?dir=asc');
    expect(parse({ dir: 'desc' }).canonicalQuery).toBe('');
    expect(parse({ sort: 'prs_merged' }).canonicalQuery).toBe('');
    expect(parse({ sort: 'prs_merged', dir: 'asc' }).canonicalQuery).toBe('?dir=asc');
    expect(parse({ sort: 'prs_merged' }).view.sort).toBeNull();
  });

  test('a reversed range is invalid', () => {
    expect(parse({ range: '2026-05..2026-03' }).view.range).toBe('all');
  });

  test('a canonical request equals its canonical query', () => {
    const parsed = parse({ range: '90d', sort: 'commits' });
    expect(parsed.requestedQuery).toBe(parsed.canonicalQuery);
  });

  test('repeated parameters are not canonical', () => {
    const parsed = parse({ range: ['6m', '90d'] });
    expect(parsed.view.range).toBe('6m');
    expect(parsed.requestedQuery).not.toBe(parsed.canonicalQuery);
  });

  test('the allowlist differs per table and the metric can be switched off', () => {
    expect(parseListView({ sort: 'survival_rate' }, DASHBOARD_SORTS).view.sort).toBeNull();
    expect(parseListView({ sort: 'survival_rate' }, PEOPLE_PAGE_SORTS).view.sort).toBe(
      'survival_rate',
    );
    const people = parseListView({ metric: 'lines' }, PEOPLE_PAGE_SORTS, { metric: false });
    expect(people.canonicalQuery).toBe('');
    expect(people.requestedQuery).toBe('?metric=lines');
  });
});

describe('sort allowlists', () => {
  test('match the read package, which owns them', () => {
    expect([...DASHBOARD_SORTS]).toEqual([...DASHBOARD_PEOPLE_SORTS]);
    expect([...PEOPLE_PAGE_SORTS]).toEqual([...PEOPLE_SORTS]);
    for (const sort of PEOPLE_SORTS) expect(defaultSortDir(sort)).toBe(readDefaultSortDir(sort));
  });
});

describe('canonicalListRedirect', () => {
  test('leaves canonical and unrelated requests alone', () => {
    expect(canonicalListRedirect('/r/acme/app', {})).toBeNull();
    expect(canonicalListRedirect('/r/acme/app', { range: '90d', sort: 'commits' })).toBeNull();
    expect(canonicalListRedirect('/r/acme/app/analyzing', { range: 'bogus' })).toBeNull();
    expect(canonicalListRedirect('/methodology', { sort: 'x' })).toBeNull();
    expect(canonicalListRedirect('/r/acme/app/areas/apps/web', { range: 'bogus' })).toBeNull();
  });

  test('sends the dashboard to its canonical URL', () => {
    expect(canonicalListRedirect('/r/acme/app', { range: 'bogus', sort: 'drop' })).toBe(
      '/r/acme/app',
    );
    expect(canonicalListRedirect('/r/acme/app', { range: 'all', sort: 'prs_merged' })).toBe(
      '/r/acme/app',
    );
    expect(canonicalListRedirect('/r/acme/app/', { sort: 'commits', dir: 'desc' })).toBe(
      '/r/acme/app?sort=commits',
    );
    expect(canonicalListRedirect('/r/acme/app', { metric: 'pie', range: '6m' })).toBe(
      '/r/acme/app?range=6m',
    );
  });

  test('the people page drops the dashboard-only metric', () => {
    expect(canonicalListRedirect('/r/acme/app/people', { metric: 'lines' })).toBe(
      '/r/acme/app/people',
    );
    expect(canonicalListRedirect('/r/acme/app/people', { sort: 'survival_rate' })).toBeNull();
    expect(canonicalListRedirect('/r/acme/app', { sort: 'survival_rate' })).toBe('/r/acme/app');
  });
});

describe('the no-JavaScript month pair on list pages', () => {
  test('from and to become a range on the dashboard and the people page', () => {
    expect(canonicalListRedirect('/r/a/b', { from: '2026-01', to: '2026-02' })).toBe(
      '/r/a/b?range=2026-01..2026-02',
    );
    expect(
      canonicalListRedirect('/r/a/b/people', { from: '2026-01', to: '2026-02', sort: 'name' }),
    ).toBe('/r/a/b/people?range=2026-01..2026-02&sort=name');
  });

  test('an invalid pair is dropped', () => {
    expect(canonicalListRedirect('/r/a/b', { from: '2026-05', to: '2026-02' })).toBe('/r/a/b');
    expect(canonicalListRedirect('/r/a/b', { from: '1969-01', to: '2026-02' })).toBe('/r/a/b');
  });
});
