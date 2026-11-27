import { describe, expect, test } from 'vitest';
import {
  analyzingPath,
  areaPath,
  githubRepoUrl,
  methodologyPath,
  peoplePath,
  personPath,
  profilePath,
  proofCardPath,
  prPath,
  repoPath,
} from './urls';

describe('urls', () => {
  test('repo paths drop the default range and keep others', () => {
    expect(repoPath('acme', 'app')).toBe('/r/acme/app');
    expect(repoPath('acme', 'app', { range: 'all' })).toBe('/r/acme/app');
    expect(repoPath('acme', 'app', { range: '6m' })).toBe('/r/acme/app?range=6m');
    expect(peoplePath('acme', 'app', { range: '90d' })).toBe('/r/acme/app/people?range=90d');
  });

  test('list views add the metric, sort and direction; the default metric is left out', () => {
    expect(repoPath('acme', 'app', { metric: 'prs' })).toBe('/r/acme/app');
    expect(
      repoPath('acme', 'app', { range: '6m', metric: 'lines', sort: 'commits', dir: 'asc' }),
    ).toBe('/r/acme/app?range=6m&metric=lines&sort=commits&dir=asc');
    expect(peoplePath('acme', 'app', { sort: 'name', dir: 'asc' })).toBe(
      '/r/acme/app/people?sort=name&dir=asc',
    );
  });

  test('segments are encoded', () => {
    expect(repoPath('a b', 'c/d')).toBe('/r/a%20b/c%2Fd');
    expect(personPath('acme', 'app', '~42')).toBe('/r/acme/app/people/~42');
    expect(personPath('acme', 'app', 'dependabot[bot]')).toBe(
      '/r/acme/app/people/dependabot%5Bbot%5D',
    );
  });

  test('person paths are canonical: defaults and parameters that do not apply are left out', () => {
    expect(personPath('acme', 'app', 'ada', { range: 'all', tab: 'overview', metric: 'prs' })).toBe(
      '/r/acme/app/people/ada',
    );
    expect(
      personPath('acme', 'app', 'ada', { range: '6m', tab: 'prs', sort: 'lines', dir: 'asc' }),
    ).toBe('/r/acme/app/people/ada?range=6m&tab=prs&sort=lines&dir=asc');
    expect(personPath('acme', 'app', 'ada', { tab: 'reviews', sort: 'date', dir: 'desc' })).toBe(
      '/r/acme/app/people/ada?tab=reviews',
    );
    expect(personPath('acme', 'app', 'ada', { metric: 'reviews' })).toBe(
      '/r/acme/app/people/ada?metric=reviews',
    );
  });

  test('area paths keep slashes between segments', () => {
    expect(areaPath('acme', 'app', 'apps/web/src')).toBe('/r/acme/app/areas/apps/web/src');
    expect(areaPath('acme', 'app', 'docs', { range: '12m' })).toBe(
      '/r/acme/app/areas/docs?range=12m',
    );
  });

  test('the root area is /areas, without a trailing slash that would redirect', () => {
    expect(areaPath('acme', 'app', '')).toBe('/r/acme/app/areas');
    expect(areaPath('acme', 'app', '', { range: '6m' })).toBe('/r/acme/app/areas?range=6m');
  });

  test('area paths encode every segment so awkward names round-trip', () => {
    const path = 'docs/a b#c%d.e_f/日本語-café/caf\\351';
    const href = areaPath('acme', 'app', path);
    expect(href).toBe(
      '/r/acme/app/areas/docs/a%20b%23c%25d.e_f/%E6%97%A5%E6%9C%AC%E8%AA%9E-caf%C3%A9/caf%5C351',
    );
    // Decoding each segment once gives the path back.
    const decoded = href
      .split('/areas/')[1]
      ?.split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
    expect(decoded).toBe(path);
  });

  test('area views are canonical: defaults left out, the rest in a fixed order', () => {
    expect(
      areaPath('acme', 'app', 'docs', {
        range: '6m',
        metric: 'commits',
        sort: 'name',
        dir: 'desc',
        page: 3,
      }),
    ).toBe('/r/acme/app/areas/docs?range=6m&metric=commits&sort=name&dir=desc&page=3');
    expect(
      areaPath('acme', 'app', 'docs', { sort: 'lines', dir: 'desc', page: 1, metric: 'prs' }),
    ).toBe('/r/acme/app/areas/docs');
  });

  test('analyzing path carries the run id', () => {
    expect(analyzingPath('acme', 'app')).toBe('/r/acme/app/analyzing');
    expect(analyzingPath('acme', 'app', 'abc')).toBe('/r/acme/app/analyzing?run=abc');
  });

  test('other pages', () => {
    expect(prPath('acme', 'app', 12)).toBe('/r/acme/app/prs/12');
    expect(proofCardPath('ada', 'acme', 'app')).toBe('/u/ada/r/acme/app');
    expect(proofCardPath('~42', 'a b', 'c')).toBe('/u/~42/r/a%20b/c');
    expect(profilePath('ada')).toBe('/u/ada');
    expect(profilePath('ada', { range: 'all' })).toBe('/u/ada');
    expect(profilePath('ada', { range: '12m' })).toBe('/u/ada?range=12m');
    expect(profilePath('~42')).toBe('/u/~42');
    expect(methodologyPath()).toBe('/methodology');
    expect(methodologyPath('#commits')).toBe('/methodology#commits');
    expect(methodologyPath('commits')).toBe('/methodology#commits');
    expect(githubRepoUrl('acme', 'app')).toBe('https://github.com/acme/app');
  });
});
