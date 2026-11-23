import { describe, expect, test } from 'vitest';
import {
  buildAllFeatureClusters,
  buildFeatureClusters,
  type ClusterPr,
  MAX_CLUSTERS_PER_SUBJECT,
  scopeOf,
} from './clusters';

const DAY = 24 * 60 * 60 * 1000;
const modules = new Map([
  [0, { path: '', name: 'widgets' }],
  [1, { path: 'apps/web', name: 'web' }],
  [2, { path: 'packages/core', name: 'core' }],
]);

const pr = (number: number, over: Partial<ClusterPr> = {}): ClusterPr => ({
  number,
  kind: 'feat',
  mergedAt: number * DAY,
  scope: null,
  labels: [],
  moduleAreaId: 1,
  ...over,
});

describe('scopeOf', () => {
  test('title scope first, then the first non-kind label', () => {
    expect(scopeOf({ scope: 'auth', labels: ['billing'] })).toBe('auth');
    expect(scopeOf({ scope: null, labels: ['bug', 'billing', 'search'] })).toBe('billing');
    expect(scopeOf({ scope: null, labels: ['bug', 'type: feature'] })).toBeNull();
    expect(scopeOf({ scope: null, labels: [] })).toBeNull();
  });
});

describe('buildFeatureClusters', () => {
  test('groups by module and scope; needs two PRs; names fall back to module · scope', () => {
    const clusters = buildFeatureClusters(
      [
        pr(1, { scope: 'auth' }),
        pr(2, { scope: 'auth', kind: 'fix' }),
        pr(3, { scope: 'auth', moduleAreaId: 2 }),
        pr(4),
        pr(5),
      ],
      modules,
    );
    expect(clusters.map((c) => [c.key, c.name, c.prNumbers])).toEqual([
      ['apps/web|*', 'web', [4, 5]],
      ['apps/web|auth', 'web · auth', [1, 2]],
      ['packages/core|~', 'Other work in core', [3]],
    ]);
    expect(clusters[1]).toMatchObject({
      areaId: 1,
      nameSource: 'fallback',
      kindCounts: { feat: 1, fix: 1 },
      firstMergedAt: 1 * DAY,
      lastMergedAt: 2 * DAY,
    });
  });

  test('singletons of one module are pooled into one other-work bucket', () => {
    const clusters = buildFeatureClusters(
      [pr(1, { scope: 'a' }), pr(2, { scope: 'b' }), pr(3, { scope: 'c', moduleAreaId: 2 })],
      modules,
    );
    expect(clusters.map((c) => [c.key, c.prNumbers])).toEqual([
      ['apps/web|~', [1, 2]],
      ['packages/core|~', [3]],
    ]);
  });

  test('uses labels for the scope and the root module name when a PR has no files', () => {
    const clusters = buildFeatureClusters(
      [
        pr(1, { labels: ['search'], moduleAreaId: 0 }),
        pr(2, { labels: ['search'], moduleAreaId: 0 }),
      ],
      modules,
    );
    expect(clusters[0]).toMatchObject({ key: '|search', name: 'widgets · search' });
  });

  test('ordered by PR count, then most recent merge; capped at 12', () => {
    const many: ClusterPr[] = [];
    for (let i = 0; i < 14; i += 1) {
      many.push(pr(100 + 2 * i, { scope: `s${i}`, mergedAt: i * DAY }));
      many.push(pr(101 + 2 * i, { scope: `s${i}`, mergedAt: i * DAY }));
    }
    many.push(pr(1, { scope: 'big' }), pr(2, { scope: 'big' }), pr(3, { scope: 'big' }));
    const clusters = buildFeatureClusters(many, modules);
    expect(clusters).toHaveLength(MAX_CLUSTERS_PER_SUBJECT);
    expect(clusters[0]?.key).toBe('apps/web|big');
    expect(clusters[1]?.key).toBe('apps/web|s13');
    expect(clusters[11]?.key).toBe('apps/web|s3');
  });

  test('no PRs, no clusters', () => {
    expect(buildFeatureClusters([], modules)).toEqual([]);
  });
});

describe('buildAllFeatureClusters', () => {
  const credited = (number: number, credits: number[], over: Partial<ClusterPr> = {}) => ({
    ...pr(number, over),
    credits,
  });

  test('repository first, then people by id; bots get none and do not count for the repository', () => {
    const rows = buildAllFeatureClusters(
      [credited(1, [5, 2]), credited(2, [5, 2]), credited(3, [9]), credited(4, [9, 5])],
      modules,
      (id) => id === 9,
    );
    expect(rows.map((r) => [r.id, r.personId, r.prNumbers])).toEqual([
      [0, null, [1, 2, 4]],
      [1, 2, [1, 2]],
      [2, 5, [1, 2, 4]],
    ]);
  });

  test('no PRs, no clusters', () => {
    expect(buildAllFeatureClusters([], modules, () => false)).toEqual([]);
  });
});
