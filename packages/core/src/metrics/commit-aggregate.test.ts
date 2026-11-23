import { describe, expect, test } from 'vitest';
import { buildLineage } from '../areas/lineage';
import { buildAreaTree } from '../areas/tree';
import {
  type AggregateCommit,
  type AggregateFile,
  createCommitAggregator,
  type EXCLUSION_REASONS,
} from './commit-aggregate';
import { createRepoWeekly } from './repo-weekly';
import { createActivityTracker } from './tenure';
import { createPersonWeekly } from './weekly';

const at = (iso: string) => Date.parse(iso);
const file = (
  path: string,
  additions: number | null,
  deletions: number | null,
  fileClass: AggregateFile['fileClass'] = 'source',
  extra: Partial<AggregateFile> = {},
): AggregateFile => ({
  path,
  oldPath: null,
  additions,
  deletions,
  fileClass,
  isOutlier: false,
  ...extra,
});

// HEAD: src/a.ts (renamed from src/old.ts at commit 3), docs/guide.md, data.json. Areas: 0 root,
// 1 docs, 2 src. Persons 1 and 2 are humans, 3 is a bot.
const head = ['src/a.ts', 'docs/guide.md', 'data.json'];
const tree = buildAreaTree(head, 'widgets');

const COMMITS: AggregateCommit[] = [
  {
    sha: 'c1',
    order: 1,
    authoredAt: at('2026-01-05T10:00:00Z'),
    isSweep: false,
    prNumber: null,
    credits: [{ personId: 1, share: 1 }],
    files: [
      file('src/old.ts', 10, 0),
      file('dist/out.js', 100, 0, 'generated'),
      file('yarn.lock', 50, 10, 'lockfile'),
      file('logo.png', null, null, 'binary'),
    ],
  },
  {
    sha: 'c2',
    order: 2,
    authoredAt: at('2026-01-06T10:00:00Z'),
    isSweep: false,
    prNumber: 7,
    credits: [
      { personId: 1, share: 0.5 },
      { personId: 2, share: 0.5 },
    ],
    files: [file('src/old.ts', 4, 2), file('docs/guide.md', 6, 0, 'docs')],
  },
  {
    sha: 'c3',
    order: 3,
    authoredAt: at('2026-01-12T10:00:00Z'),
    isSweep: false,
    prNumber: null,
    credits: [{ personId: 2, share: 1 }],
    files: [file('src/a.ts', 1, 1, 'source', { oldPath: 'src/old.ts' })],
  },
  {
    sha: 'c4',
    order: 4,
    authoredAt: at('2026-01-12T11:00:00Z'),
    isSweep: true,
    prNumber: null,
    credits: [{ personId: 3, share: 1 }],
    files: [file('src/a.ts', 100, 100)],
  },
  {
    sha: 'c5',
    order: 5,
    authoredAt: at('2026-01-13T10:00:00Z'),
    isSweep: false,
    prNumber: null,
    credits: [{ personId: 1, share: 1 }],
    files: [file('data.json', 6000, 0, 'config', { isOutlier: true })],
  },
];

const weeklyAreas = new Set([0, 1, 2]);

function aggregate(commits = COMMITS, reverted: string[] = []) {
  const weekly = createPersonWeekly();
  const repoWeekly = createRepoWeekly();
  const activity = createActivityTracker();
  const aggregator = createCommitAggregator({
    tree,
    weeklyAreaIds: weeklyAreas,
    moduleAreaOf: (areaId) => areaId,
    lineage: buildLineage(
      [{ oldPath: 'src/old.ts', newPath: 'src/a.ts', order: 3 }],
      new Set(head),
    ),
    isBot: (personId) => personId === 3,
    revertedShas: new Set(reverted),
    weekly,
    repoWeekly,
    activity,
  });
  for (const commit of commits) aggregator.add(commit);
  return { aggregator, weekly, repoWeekly, activity, result: aggregator.finish() };
}

const excluded = (over: Partial<Record<(typeof EXCLUSION_REASONS)[number], number>>) => ({
  generated: 0,
  vendored: 0,
  lockfile: 0,
  binary: 0,
  sweep: 0,
  outlier: 0,
  ...over,
});

describe('createCommitAggregator: hand-computed scenario', () => {
  const { result, weekly, repoWeekly, activity, aggregator } = aggregate();

  test('person 1: counted lines, exclusions, classes, churn and breadth', () => {
    const p = result.persons.get(1);
    expect(p).toMatchObject({
      commits: 3,
      linesAddedEffective: 15, // 10 (c1) + 5 (half of c2's 10); c5 is an outlier
      linesDeletedEffective: 1,
      linesAddedRaw: 6165, // 160 + 5 + 6000
      linesDeletedRaw: 11, // 10 + 1
      linesAddedOwnership: 12,
      commitsReverted: 0,
      filesTouched: 3, // src/a.ts, docs/guide.md, data.json
      modulesTouched: 3, // src, docs, root
    });
    expect(p?.linesExcluded).toEqual(excluded({ generated: 100, lockfile: 60, outlier: 6000 }));
    expect(p?.linesByClass).toEqual({ source: 12, test: 0, docs: 3, config: 0 });
    expect(p?.churnLinesSelf).toBeCloseTo(2, 12); // c2 rewrote 2 of c1's lines; both credited on c2
    expect(p?.churnLinesOthers).toBeCloseTo(0.5, 12); // c3 (person 2) removed 1 of c2's lines; half theirs
  });

  test('person 2: shares of the co-authored commit and of the rename commit', () => {
    const p = result.persons.get(2);
    expect(p).toMatchObject({
      commits: 2,
      linesAddedEffective: 6,
      linesDeletedEffective: 2,
      linesAddedRaw: 6,
      linesDeletedRaw: 2,
      linesAddedOwnership: 3,
      filesTouched: 2,
      modulesTouched: 2,
    });
    expect(p?.linesByClass).toEqual({ source: 3, test: 0, docs: 3, config: 0 });
    expect(p?.churnLinesSelf).toBeCloseTo(0.5, 12);
    expect(p?.churnLinesOthers).toBe(0);
  });

  test('the sweep counts as a commit for the bot but adds no lines, files or churn', () => {
    const p = result.persons.get(3);
    expect(p).toMatchObject({
      commits: 1,
      linesAddedEffective: 0,
      linesAddedRaw: 100,
      linesDeletedRaw: 100,
      filesTouched: 0,
      modulesTouched: 0,
    });
    expect(p?.linesExcluded).toEqual(excluded({ sweep: 200 }));
  });

  test('repo totals: bot commits are left out, bot lines stay; lines reconcile', () => {
    expect(result.repo).toMatchObject({
      commits: 4,
      linesAddedEffective: 21,
      linesDeletedEffective: 3,
      linesAddedRaw: 6271,
      linesDeletedRaw: 113,
      linesAddedOwnership: 15,
      firstCommitAt: at('2026-01-05T10:00:00Z'),
      lastCommitAt: at('2026-01-13T10:00:00Z'),
    });
    expect(result.repo.linesExcluded).toEqual(
      excluded({ generated: 100, lockfile: 60, sweep: 200, outlier: 6000 }),
    );
    expect(result.repo.linesByClass).toEqual({ source: 15, test: 0, docs: 6, config: 0 });
    const kept = result.repo.linesAddedEffective + result.repo.linesDeletedEffective;
    const dropped = Object.values(result.repo.linesExcluded).reduce((a, b) => a + b, 0);
    expect(kept + dropped).toBe(result.repo.linesAddedRaw + result.repo.linesDeletedRaw);
  });

  test('per-person lines add up to the repo lines (every commit is fully credited)', () => {
    let added = 0;
    for (const stats of result.persons.values()) added += stats.linesAddedEffective;
    expect(added).toBeCloseTo(result.repo.linesAddedEffective, 9);
  });

  test('area totals are subtree totals', () => {
    const byId = new Map(result.areas.map((a) => [a.areaId, a]));
    expect(byId.get(2)).toMatchObject({
      commits: 3, // c1, c2, c3; c4 is a bot's
      linesAddedEffective: 15,
      linesDeletedEffective: 3,
      contributors: 2,
      firstActivityAt: at('2026-01-05T10:00:00Z'),
      lastActivityAt: at('2026-01-12T10:00:00Z'),
    });
    expect(byId.get(1)).toMatchObject({ commits: 1, linesAddedEffective: 6, contributors: 2 });
    expect(byId.get(0)).toMatchObject({
      commits: 4,
      linesAddedEffective: 21,
      linesDeletedEffective: 3,
      contributors: 2,
    });
    // The root is the sum of its direct files (data.json: 0 effective) and its children.
    expect(byId.get(0)?.linesAddedEffective).toBe(
      (byId.get(1)?.linesAddedEffective ?? 0) + (byId.get(2)?.linesAddedEffective ?? 0),
    );
  });

  test('area x person totals', () => {
    const find = (areaId: number, personId: number) =>
      result.areaPersons.find((a) => a.areaId === areaId && a.personId === personId);
    expect(find(2, 1)).toMatchObject({
      commits: 2,
      linesAddedEffective: 12,
      linesDeletedEffective: 1,
      firstAt: at('2026-01-05T10:00:00Z'),
      lastAt: at('2026-01-06T10:00:00Z'),
    });
    expect(find(2, 2)).toMatchObject({
      commits: 2,
      linesAddedEffective: 3,
      linesDeletedEffective: 2,
    });
    expect(find(1, 2)).toMatchObject({ commits: 1, linesAddedEffective: 3 });
    expect(find(1, 3)).toBeUndefined();
  });

  test('weekly rollup per person', () => {
    const rows = weekly.rows();
    const row = (personId: number, week: string) =>
      rows.find((r) => r.personId === personId && r.week === week);
    expect(row(1, '2026-01-05')).toMatchObject({
      commits: 2,
      linesAddedEffective: 15,
      linesDeletedEffective: 1,
      linesAddedOwnership: 12,
      churnLines: 2.5, // churn is bucketed by the week the rewritten lines were written
    });
    expect(row(1, '2026-01-12')).toMatchObject({ commits: 1, linesAddedEffective: 0 });
    expect(row(2, '2026-01-05')).toMatchObject({
      commits: 1,
      linesAddedEffective: 5,
      churnLines: 0.5,
    });
    expect(row(2, '2026-01-12')).toMatchObject({ commits: 1, linesAddedEffective: 1 });
    expect(row(3, '2026-01-12')).toMatchObject({ commits: 1 });
    // Σ weekly = totals.
    for (const [personId, stats] of result.persons) {
      const own = rows.filter((r) => r.personId === personId);
      expect(own.reduce((sum, r) => sum + r.commits, 0)).toBe(stats.commits);
      expect(own.reduce((sum, r) => sum + r.linesAddedEffective, 0)).toBeCloseTo(
        stats.linesAddedEffective,
        9,
      );
    }
  });

  test('repo weekly series count human commits and the human share of lines only', () => {
    const rows = repoWeekly.rows(new Map());
    // Week 2026-01-05: c1 (person 1) and c2 (persons 1 and 2); week 2026-01-12: c3 (person 2),
    // c4 is a bot sweep (no commit, no lines), c5 is an outlier (no lines).
    expect(
      rows.map((r) => [r.week, r.commits, r.linesAddedEffective, r.linesDeletedEffective]),
    ).toEqual([
      ['2026-01-05', 2, 20, 2],
      ['2026-01-12', 2, 1, 1],
    ]);
    // Σ weekly = the non-bot all-time figure (person lines of humans), bots left out.
    const humans = [...result.persons].filter(([personId]) => personId !== 3);
    expect(rows.reduce((sum, r) => sum + r.linesAddedEffective, 0)).toBeCloseTo(
      humans.reduce((sum, [, stats]) => sum + stats.linesAddedEffective, 0),
      9,
    );
    expect(rows.reduce((sum, r) => sum + r.commits, 0)).toBe(result.repo.commits);
  });

  test('every credited commit is an activity event', () => {
    expect(activity.tenureOf(1)).toMatchObject({ tenureDays: 9, activeWeeks: 2 });
    expect(activity.tenureOf(3)?.tenureDays).toBe(1);
  });

  test('area weekly rows are released week by week', () => {
    const fresh = aggregate();
    const early = fresh.aggregator.drainAreaWeekly(Date.UTC(2026, 0, 12));
    expect(new Set(early.map((r) => r.week))).toEqual(new Set([Date.UTC(2026, 0, 5)]));
    expect(early.find((r) => r.areaId === 2 && r.personId === 1)).toMatchObject({
      commits: 2,
      linesAddedEffective: 12,
      linesDeletedEffective: 1,
    });
    const rest = fresh.aggregator.drainAreaWeekly(null);
    expect(new Set(rest.map((r) => r.week))).toEqual(new Set([Date.UTC(2026, 0, 12)]));
    expect(fresh.aggregator.drainAreaWeekly(null)).toEqual([]);
    expect(aggregator.drainAreaWeekly(null).length).toBeGreaterThan(0);
  });
});

describe('createCommitAggregator: details', () => {
  test('reverted commits count for every credited person and mark their PR', () => {
    const { result } = aggregate(COMMITS, ['c2']);
    expect(result.persons.get(1)?.commitsReverted).toBe(1);
    expect(result.persons.get(2)?.commitsReverted).toBe(1);
    expect(result.revertedPrNumbers).toEqual(new Set([7]));
  });

  test('merged PRs are recorded on the areas they touch', () => {
    const { aggregator } = aggregate();
    aggregator.recordPrMerged({
      areaIds: [0, 1],
      personIds: [1, 3],
      at: at('2026-02-02T00:00:00Z'),
    });
    const { areaPersons } = aggregator.finish();
    const find = (areaId: number, personId: number) =>
      areaPersons.find((a) => a.areaId === areaId && a.personId === personId);
    expect(find(1, 1)).toMatchObject({
      prsMerged: 1,
      commits: 1,
      lastAt: at('2026-02-02T00:00:00Z'),
    });
    expect(find(1, 3)).toMatchObject({
      prsMerged: 1,
      commits: 0,
      firstAt: at('2026-02-02T00:00:00Z'),
    });
  });

  test('a commit without credited persons still counts its lines for the repo', () => {
    const { result } = aggregate([{ ...(COMMITS[0] as AggregateCommit), credits: [] }]);
    expect(result.persons.size).toBe(0);
    expect(result.repo.linesAddedEffective).toBe(10);
    expect(result.repo.commits).toBe(0);
  });

  test('deleted files are attributed to the deepest surviving directory', () => {
    const { result } = aggregate([
      {
        sha: 'x',
        order: 1,
        authoredAt: at('2026-01-05T10:00:00Z'),
        isSweep: false,
        prNumber: null,
        credits: [{ personId: 1, share: 1 }],
        files: [file('src/gone/old.ts', 3, 0)],
      },
    ]);
    const src = result.areas.find((a) => a.areaId === 2);
    expect(src?.linesAddedEffective).toBe(3);
    expect(result.persons.get(1)?.filesTouched).toBe(1);
  });

  test('co-author line split: n persons get 1/n each and sum to the whole', () => {
    const credits = [1, 2, 3, 4].map((personId) => ({ personId, share: 0.25 }));
    const { result } = aggregate([
      { ...(COMMITS[1] as AggregateCommit), credits, files: [file('src/a.ts', 8, 4)] },
    ]);
    for (const personId of [1, 2, 4]) {
      expect(result.persons.get(personId)).toMatchObject({
        commits: 1,
        linesAddedEffective: 2,
        linesDeletedEffective: 1,
      });
    }
  });

  test('weekly rows exist only for the areas of the weekly policy; totals cover every area', () => {
    const weeklyOnlyRoot = new Set([0]);
    const weekly = createPersonWeekly();
    const aggregator = createCommitAggregator({
      tree,
      weeklyAreaIds: weeklyOnlyRoot,
      moduleAreaOf: (areaId) => areaId,
      lineage: buildLineage([], new Set(head)),
      isBot: () => false,
      revertedShas: new Set(),
      weekly,
      repoWeekly: createRepoWeekly(),
      activity: createActivityTracker(),
    });
    for (const commit of COMMITS.slice(0, 3)) aggregator.add(commit);
    aggregator.recordPrMerged({ areaIds: [0, 2], personIds: [1], at: at('2026-01-06T00:00:00Z') });
    const rows = aggregator.drainAreaWeekly(null);
    expect(new Set(rows.map((r) => r.areaId))).toEqual(new Set([0]));
    expect(aggregator.finish().areas.map((a) => a.areaId)).toEqual([0, 1, 2]);
  });

  test('a merged PR recorded before the commits lands in its own week, even without commits', () => {
    const weekly = createPersonWeekly();
    const aggregator = createCommitAggregator({
      tree,
      weeklyAreaIds: weeklyAreas,
      moduleAreaOf: (areaId) => areaId,
      lineage: buildLineage([], new Set(head)),
      isBot: () => false,
      revertedShas: new Set(),
      weekly,
      repoWeekly: createRepoWeekly(),
      activity: createActivityTracker(),
    });
    aggregator.recordPrMerged({
      areaIds: [0, 2],
      personIds: [1, 2],
      at: at('2026-02-04T08:00:00Z'),
    });
    aggregator.add(COMMITS[0] as AggregateCommit);
    // Draining up to the PR's week releases the commit's week only.
    expect(new Set(aggregator.drainAreaWeekly(Date.UTC(2026, 1, 2)).map((r) => r.week))).toEqual(
      new Set([Date.UTC(2026, 0, 5)]),
    );
    const rest = aggregator.drainAreaWeekly(null);
    expect(rest).toHaveLength(4);
    expect(rest.every((r) => r.week === Date.UTC(2026, 1, 2) && r.prsMerged === 1)).toBe(true);
    expect(rest.every((r) => r.commits === 0 && r.linesAddedEffective === 0)).toBe(true);
  });

  test('lineage uses the commit order it is given, not the arrival order (rebased rename)', () => {
    // The rename was authored first but committed (rebased) after the edit: lineage order 2 vs 1.
    const lineage = buildLineage(
      [{ oldPath: 'old/x.ts', newPath: 'src/a.ts', order: 2 }],
      new Set(head),
    );
    const make = (sha: string, order: number, day: string, path: string): AggregateCommit => ({
      sha,
      order,
      authoredAt: at(`2026-01-${day}T10:00:00Z`),
      isSweep: false,
      prNumber: null,
      credits: [{ personId: 1, share: 1 }],
      files: [file(path, 2, 0)],
    });
    const aggregator = createCommitAggregator({
      tree,
      weeklyAreaIds: weeklyAreas,
      moduleAreaOf: (areaId) => areaId,
      lineage,
      isBot: () => false,
      revertedShas: new Set(),
      weekly: createPersonWeekly(),
      repoWeekly: createRepoWeekly(),
      activity: createActivityTracker(),
    });
    aggregator.add(make('rename', 2, '05', 'src/a.ts'));
    aggregator.add(make('edit', 1, '06', 'old/x.ts'));
    const src = aggregator.finish().areas.find((a) => a.areaId === 2);
    expect(src?.linesAddedEffective).toBe(4);
    expect(aggregator.drainAreaWeekly(null).filter((r) => r.areaId === 2)[0]?.commits).toBe(2);
  });

  test('drains more than 150k weekly rows at once', () => {
    const aggregator = createCommitAggregator({
      tree,
      weeklyAreaIds: weeklyAreas,
      moduleAreaOf: (areaId) => areaId,
      lineage: buildLineage([], new Set(head)),
      isBot: () => false,
      revertedShas: new Set(),
      weekly: createPersonWeekly(),
      repoWeekly: createRepoWeekly(),
      activity: createActivityTracker(),
    });
    const people = Array.from({ length: 2000 }, (_, i) => i + 1);
    for (let week = 0; week < 100; week += 1) {
      aggregator.recordPrMerged({
        areaIds: [0],
        personIds: people,
        at: Date.UTC(2020, 0, 6) + week * 7 * 86_400_000,
      });
    }
    expect(aggregator.drainAreaWeekly(null)).toHaveLength(200_000);
  });

  test('no activity at all', () => {
    const { result } = aggregate([]);
    expect(result.persons.size).toBe(0);
    expect(result.repo).toMatchObject({ commits: 0, firstCommitAt: null, lastCommitAt: null });
    expect(result.areas).toEqual([]);
  });
});
