// Integration tests of the `aggregating` stage.
//
// Golden file: `fixtures/acme.golden.json` holds every `run_*` table of the acme run (person ids
// replaced by their natural key). Changes to it must be reviewed line by line. After an intended
// change of a metric, regenerate it with:
//
//   UPDATE_GOLDEN=1 pnpm test:int -- apps/worker/test/aggregating.int.test.ts
//
// and review the diff.

import { readFile, writeFile } from 'node:fs/promises';
import { type Clock, kindOfLabel } from '@shiplog/core';
import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRepoRecord, getRunRecord } from '@shiplog/db/worker';
import { applyLlmPrKinds, claimQueuedRuns } from '@shiplog/db/write';
import { createFixtureRepo, type FixtureRepo } from '@shiplog/git/testing';
import { createFakeGithubApi, type FakeGithubData } from '@shiplog/github/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { WorkerDeps } from '../src/deps';
import type { StageContext } from '../src/pipeline/types';
import { createAggregating, createAreaWeeklyWriter } from '../src/stages/aggregating';
import { analyzingOwnership } from '../src/stages/analyzing-ownership';
import { ACME_REPO, acmeGithubData, buildAcme } from './helpers/acme';
import { driveRun } from './helpers/drive';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { digestRunTables, readRunTables, readRunTablesForGolden } from './helpers/run-tables';
import { buildTrio, TRIO_REPO, TRIO_USERS, trioGithubData } from './helpers/trio';

const GOLDEN_PATH = new URL('./fixtures/acme.golden.json', import.meta.url).pathname;

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});

interface Prepared {
  runId: string;
  deps: WorkerDeps;
  env: TestEnv;
  repo: FixtureRepo;
}

/** Runs the pipeline through `aggregating` for a fixture, leaving the run `running`. */
async function runThroughAggregating(
  repo: FixtureRepo,
  data: FakeGithubData,
  names: { owner: string; name: string },
  clock?: Clock,
): Promise<Prepared> {
  const env = await createTestEnv({ db, github: createFakeGithubApi(data), clock });
  await env.serve(repo, names.owner, names.name);
  const { runId } = await requestAnalysis(db, {
    owner: names.owner,
    name: names.name,
    now: FIXED_NOW,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
  const result = await driveRun(env.deps, runId, { until: 'aggregating' });
  expect(result.terminalError).toBeNull();
  return { runId, deps: env.deps, env, repo };
}

/** Executes the aggregating stage once more by hand (as the stage wrapper would). */
async function executeAggregating(
  { runId, deps }: Prepared,
  stage = createAggregating(),
): Promise<ReturnType<typeof stage>> {
  const run = await getRunRecord(db, runId);
  if (!run?.repoId) throw new Error('run without repository');
  const ctx: StageContext = {
    run,
    repo: await getRepoRecord(db, run.repoId),
    deps,
    log: deps.logger,
    progress: async () => undefined,
    signal: new AbortController().signal,
    attempt: 1,
    maxAttempts: 5,
  };
  return stage(ctx);
}

type Row = Record<string, unknown>;

/** Asserts the listed columns; fractional numbers are compared to 5 decimals (float4 columns). */
function expectColumns(actual: Row | undefined, expected: Row): void {
  expect(actual, 'row exists').toBeDefined();
  for (const [key, want] of Object.entries(expected)) {
    const got = actual?.[key];
    if (typeof want === 'number' && !Number.isInteger(want)) {
      expect(got, key).toBeCloseTo(want, 5);
    } else {
      expect(got, key).toEqual(want);
    }
  }
}

const ZERO_EXCLUDED = { generated: 0, vendored: 0, lockfile: 0, binary: 0, sweep: 0, outlier: 0 };
const ZERO_CLASSES = { source: 0, test: 0, docs: 0, config: 0 };
const NO_KINDS = { feat: 0, fix: 0, refactor: 0, perf: 0, test: 0, docs: 0, chore: 0, other: 0 };

/** Every `run_person_stats` column with its value for "no activity"; ownership columns stay here. */
const PERSON_DEFAULTS: Row = {
  is_bot: false,
  commits: 0,
  lines_added_effective: 0,
  lines_deleted_effective: 0,
  lines_added_raw: 0,
  lines_deleted_raw: 0,
  lines_excluded: ZERO_EXCLUDED,
  lines_by_class: ZERO_CLASSES,
  lines_added_ownership: 0,
  surviving_lines: 0, // Task 9
  survival_rate: null, // Task 9
  surviving_share: 0, // Task 9
  churn_lines_self: 0,
  churn_lines_others: 0,
  churn_rate: null,
  commits_reverted: 0,
  files_touched: 0,
  modules_touched: 0,
  modules_top_owner: 0, // Task 9
  modules_sole_knowledge: 0, // Task 9
  prs_opened: 0,
  prs_merged: 0,
  prs_by_kind: NO_KINDS,
  pr_median_hours_to_merge: null,
  issues_closed: 0,
  issues_closed_weighted: 0,
  reviews_substantive: 0,
  reviews_approval_only: 0,
  reviews_total: 0,
  prs_reviewed: 0,
  authors_reviewed: 0,
  first_responses: 0,
  median_first_response_hours: null,
};

/**
 * Asserts a whole `run_person_stats` row: the listed columns override the defaults above and every
 * other column must hold its default, so no column escapes the check.
 */
function expectFullRow(actual: Row | undefined, overrides: Row): void {
  const { person_id: _personId, ...columns } = actual ?? {};
  const expected = { ...PERSON_DEFAULTS, ...overrides };
  expect(Object.keys(columns).sort()).toEqual(Object.keys(expected).sort());
  expectColumns(actual, expected);
}

describe('hand-computed repository: six people and a bot', () => {
  let prepared: Prepared;
  let tables: Record<string, Row[]>;
  const personOf = new Map<string, number>();
  let zedId = 0;
  const sha = (id: string) => prepared.repo.sha(id);

  beforeAll(async () => {
    await resetDb(db);
    const repo = await buildTrio();
    prepared = await runThroughAggregating(repo, trioGithubData(repo), {
      owner: 'trio',
      name: 'app',
    });
    expect((await executeAggregating(prepared)).status).toBe('done');
    tables = await readRunTables(db, prepared.runId);
    for (const [key, user] of Object.entries(TRIO_USERS)) {
      const [person] = await db
        .select({ id: schema.people.id })
        .from(schema.people)
        .where(eq(schema.people.githubUserId, user.id));
      if (person) personOf.set(key, person.id);
    }
  });
  afterAll(async () => {
    await prepared.env.close();
    await prepared.repo.dispose();
  });

  const person = (key: string) => personOf.get(key) as number;
  const statsOf = (key: string) =>
    tables.run_person_stats?.find((r) => r.person_id === person(key));
  const weeklyOf = (key: string, week: string) =>
    tables.run_person_weekly?.find((r) => r.person_id === person(key) && r.week === week);
  const areaId = (path: string) => tables.run_areas?.find((r) => r.path === path)?.id as number;

  test('identities: seven people have activity; zed is unlinked, the bot is flagged', async () => {
    expect(personOf.size).toBe(6); // zed has no GitHub id
    expect(tables.run_person_stats).toHaveLength(7);
    const kinds = await db
      .select({ id: schema.people.id, kind: schema.people.kind })
      .from(schema.people);
    expect(kinds.find((k) => k.id === personOf.get('bot'))?.kind).toBe('bot');
    const unlinked = kinds.filter((k) => k.kind === 'unlinked');
    expect(unlinked).toHaveLength(1);
    zedId = (unlinked[0] as { id: number }).id;
    expect(statsOf('bot')?.is_bot).toBe(true);
    expect(statsOf('ada')?.is_bot).toBe(false);
  });

  test('run_person_stats: ada (author, co-author, squash co-credit, reviewer)', () => {
    expectFullRow(statsOf('ada'), {
      commits: 5, // c1, c3, c4 (squash credit), c5, c8
      lines_added_effective: 93.5, // 79 (c1) + 4.5 (c3 half of 9) + 6 (c4 half of 12) + 2 (c5) + 2 (c8)
      lines_deleted_effective: 2,
      lines_added_raw: 203.5, // 179 (c1 incl. 100 generated) + 4.5 + 16 (c4 half of 12 + 20 lock) + 2 + 2
      lines_deleted_raw: 2,
      lines_excluded: { ...ZERO_EXCLUDED, generated: 100, lockfile: 10 }, // yarn.lock 20 lines, half hers
      lines_by_class: { source: 87.5, test: 0, docs: 5, config: 1 }, // docs: 2 (c1) + 3 (c3 half)
      lines_added_ownership: 87.5,
      churn_lines_others: 6, // 4 lines of handlers (c2), 1 of view (c3 half), 1 of package.json (c9)
      churn_rate: 6 / 93.5,
      files_touched: 26, // 4 files + 20 fmt files in c1, guide.md (c3), search.ts (c4); renames keep one file
      modules_touched: 4, // (root), src/api, src/ui, docs
      prs_opened: 1,
      prs_merged: 2, // PR 1 as co-author, PR 2 as author
      prs_by_kind: { ...NO_KINDS, feat: 1, docs: 1 },
      pr_median_hours_to_merge: 4, // PR 2: created Jan 9 08:00, merged 12:00
      issues_closed: 1,
      issues_closed_weighted: 1 + Math.log2(6), // engagement 2 comments + 1 reaction + (3 - 1) participants = 5
      reviews_approval_only: 1,
      reviews_total: 1,
      prs_reviewed: 1,
      first_contribution_at: new Date('2024-01-01T09:00:00Z'),
      last_contribution_at: new Date('2024-01-11T09:00:00Z'),
      tenure_days: 11,
      active_weeks: 2,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: bob (merger of PR 1, co-author of c3, author of the sweep)', () => {
    expectFullRow(statsOf('bob'), {
      commits: 3, // c2, c3, c6 (the squash commit c4 is credited to cat and ada)
      lines_added_effective: 21.5, // 17 (c2) + 4.5 (c3); the sweep c6 adds none
      lines_deleted_effective: 4,
      lines_added_raw: 41.5, // + 20 lines of the sweep
      lines_deleted_raw: 24, // 4 + 20 of the sweep
      lines_excluded: { ...ZERO_EXCLUDED, sweep: 40 },
      lines_by_class: { source: 13.5, test: 5, docs: 3, config: 0 },
      lines_added_ownership: 18.5,
      churn_lines_others: 3, // 2 of handlers (c5) + 1 of view (c3 half); churn rate needs 50 lines
      files_touched: 5, // the sweep touches no counted lineage
      modules_touched: 4, // src/api, test, docs, src/ui
      prs_opened: 1, // PR 3, still open
      reviews_substantive: 1, // changes requested on PR 1
      reviews_total: 2, // plus a short "looks ok" comment review
      prs_reviewed: 1,
      authors_reviewed: 1,
      first_responses: 1, // PR 1: his comment at 11:00 beat ada's comment at 12:00
      median_first_response_hours: 1,
      first_contribution_at: new Date('2024-01-02T09:00:00Z'),
      last_contribution_at: new Date('2024-01-10T10:00:00Z'),
      tenure_days: 9,
      active_weeks: 2,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: cat (squash author, reverted commit, approver of the bot PR)', () => {
    expectFullRow(statsOf('cat'), {
      commits: 2, // c4 (half) and c7
      lines_added_effective: 6,
      lines_deleted_effective: 2,
      lines_added_raw: 16,
      lines_deleted_raw: 2,
      lines_excluded: { ...ZERO_EXCLUDED, lockfile: 10 },
      lines_by_class: { source: 6, test: 0, docs: 0, config: 0 },
      lines_added_ownership: 6,
      commits_reverted: 1, // c7, reverted by c8
      files_touched: 2,
      modules_touched: 1,
      prs_opened: 1,
      prs_merged: 1,
      prs_by_kind: { ...NO_KINDS, feat: 1 },
      pr_median_hours_to_merge: 29, // Jan 3 10:00 to Jan 4 15:00
      issues_closed: 1,
      issues_closed_weighted: 1 + Math.log2(6),
      reviews_approval_only: 1,
      reviews_total: 1,
      prs_reviewed: 1,
      first_responses: 1, // his approval of the bot's PR was its first response
      median_first_response_hours: 2,
      first_contribution_at: new Date('2024-01-03T10:00:00Z'),
      last_contribution_at: new Date('2024-01-12T10:00:00Z'),
      tenure_days: 10,
      active_weeks: 2,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: the bot row is complete and flagged', () => {
    expectFullRow(statsOf('bot'), {
      is_bot: true,
      commits: 1,
      lines_added_effective: 1,
      lines_deleted_effective: 1,
      lines_added_raw: 1,
      lines_deleted_raw: 1,
      lines_by_class: { ...ZERO_CLASSES, config: 1 },
      files_touched: 1,
      modules_touched: 1,
      prs_opened: 1,
      prs_merged: 1,
      prs_by_kind: { ...NO_KINDS, chore: 1 },
      pr_median_hours_to_merge: 5, // Jan 12 08:00 to 13:00
      first_contribution_at: new Date('2024-01-12T08:00:00Z'), // PR opened before its commit
      last_contribution_at: new Date('2024-01-12T13:00:00Z'),
      tenure_days: 1,
      active_weeks: 1,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: zed, unlinked, one commit', () => {
    const zed = tables.run_person_stats?.find((r) => r.person_id === zedId);
    expectFullRow(zed, {
      commits: 1,
      lines_added_effective: 4,
      lines_added_raw: 4,
      lines_by_class: { ...ZERO_CLASSES, source: 4 },
      lines_added_ownership: 4,
      files_touched: 1,
      modules_touched: 1,
      first_contribution_at: new Date('2024-01-12T15:00:00Z'),
      last_contribution_at: new Date('2024-01-12T15:00:00Z'),
      tenure_days: 1,
      active_weeks: 1,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: rae, reviewer only', () => {
    expectFullRow(statsOf('rae'), {
      reviews_substantive: 1, // two inline comments on ada's PR 2
      reviews_total: 1,
      prs_reviewed: 1,
      authors_reviewed: 1,
      first_responses: 1, // PR 2 had no earlier response
      median_first_response_hours: 2,
      first_contribution_at: new Date('2024-01-09T10:00:00Z'),
      last_contribution_at: new Date('2024-01-09T10:00:00Z'),
      tenure_days: 1,
      active_weeks: 1,
      active_week_ratio: 1,
    });
  });

  test('run_person_stats: sam, commenter only (a first response is a contribution event)', () => {
    expectFullRow(statsOf('sam'), {
      first_responses: 1, // a conversation comment on bob's open PR 3, 2 hours after it opened
      median_first_response_hours: 2,
      first_contribution_at: new Date('2024-01-10T12:00:00Z'),
      last_contribution_at: new Date('2024-01-10T12:00:00Z'),
      tenure_days: 1,
      active_weeks: 1,
      active_week_ratio: 1,
    });
  });

  test('run_repo_stats excludes bots from counts and keeps bot lines in line totals', () => {
    expect(tables.run_repo_stats).toHaveLength(1);
    expectColumns(tables.run_repo_stats?.[0], {
      contributors: 6, // ada, bob, cat, zed, rae, sam
      bots_excluded: 1,
      unlinked_people: 1,
      commits: 9, // c1-c8 and c10; the bot's c9 does not count
      lines_added_effective: 126,
      lines_deleted_effective: 9,
      lines_excluded: {
        generated: 100,
        vendored: 0,
        lockfile: 20,
        binary: 0,
        sweep: 40,
        outlier: 0,
      },
      lines_by_class: { source: 111, test: 5, docs: 8, config: 2 },
      ownership_lines_total: 108,
      surviving_lines_attributed: 0,
      prs_merged: 2,
      prs_by_kind: { feat: 1, fix: 0, refactor: 0, perf: 0, test: 0, docs: 1, chore: 0, other: 0 },
      reviews_substantive: 2, // bob on PR 1, rae on PR 2
      issues_closed: 1,
      first_commit_at: new Date('2024-01-01T09:00:00Z'),
      last_commit_at: new Date('2024-01-12T15:00:00Z'),
      modules_count: 6,
      modules_at_risk: 0,
      head_files_by_class: {
        source: 25,
        test: 1,
        docs: 2,
        config: 1,
        generated: 1,
        vendored: 0,
        lockfile: 1,
        binary: 0,
      },
    });
  });

  test('line totals reconcile: effective + excluded = raw, people (bot included) = repo', () => {
    const repo = tables.run_repo_stats?.[0] as Row;
    const people = tables.run_person_stats ?? [];
    const sum = (key: string) => people.reduce((s, r) => s + (r[key] as number), 0);
    expect(sum('lines_added_effective')).toBeCloseTo(repo.lines_added_effective as number, 9);
    expect(sum('lines_deleted_effective')).toBeCloseTo(repo.lines_deleted_effective as number, 9);
    // Raw lines of the ten commits by hand: 266 added, 29 deleted.
    expect(sum('lines_added_raw') + sum('lines_deleted_raw')).toBe(295);
    const excluded = Object.values(repo.lines_excluded as Record<string, number>);
    expect(126 + 9 + excluded.reduce((a, b) => a + b, 0)).toBe(295);
  });

  test('run_areas: tree, modules and subtree totals', () => {
    const paths = (tables.run_areas ?? []).map((r) => [r.id, r.path]);
    expect(paths).toEqual([
      [0, ''],
      [1, 'dist'],
      [2, 'docs'],
      [3, 'src'],
      [4, 'src/api'],
      [5, 'src/ui'],
      [6, 'src/ui/fmt'],
      [7, 'test'],
    ]);
    const area = (path: string) => tables.run_areas?.find((r) => r.path === path);
    expect(area('')).toMatchObject({
      is_module: true,
      module_kind: 'root',
      parent_id: null,
      depth: 0,
    });
    expect(area('src')).toMatchObject({ is_module: false, module_kind: null, parent_id: 0 });
    expect(area('src/api')).toMatchObject({ is_module: true, module_kind: 'top_level', depth: 2 });
    expect(area('src/ui/fmt')).toMatchObject({ is_module: false, depth: 3, name: 'fmt' });
    expect((tables.run_areas ?? []).filter((r) => r.is_module).map((r) => r.path)).toEqual([
      '',
      'dist',
      'docs',
      'src/api',
      'src/ui',
      'test',
    ]);

    expectColumns(area('src/api'), {
      file_count: 2,
      ownership_lines: 18,
      commits: 3, // c1, c2, c5
      lines_added_effective: 24,
      lines_deleted_effective: 6,
      contributors: 2,
      first_activity_at: new Date('2024-01-01T09:00:00Z'),
      last_activity_at: new Date('2024-01-08T09:00:00Z'),
    });
    expectColumns(area('src/ui/fmt'), {
      file_count: 20,
      ownership_lines: 60,
      commits: 2, // c1 and the sweep c6
      lines_added_effective: 60,
      lines_deleted_effective: 0,
      contributors: 2,
    });
    expectColumns(area('src/ui'), {
      file_count: 23,
      ownership_lines: 85,
      commits: 7,
      lines_added_effective: 87,
      lines_deleted_effective: 2,
      contributors: 4,
      last_activity_at: new Date('2024-01-12T15:00:00Z'),
    });
    expectColumns(area(''), {
      file_count: 31,
      ownership_lines: 108,
      commits: 9,
      lines_added_effective: 126,
      lines_deleted_effective: 9,
      contributors: 4,
    });
    // Ownership columns belong to the blame stage and stay at their defaults.
    expectColumns(area('src/api'), {
      surviving_attributed_lines: 0,
      bus_factor: null,
      top_owner_person_id: null,
      risk: 'none',
      ownership_coverage: 0,
    });
  });

  test('subtree invariant: an area equals its direct files plus its children', () => {
    const areas = tables.run_areas ?? [];
    for (const parent of areas) {
      const children = areas.filter((a) => a.parent_id === parent.id);
      if (children.length === 0) continue;
      const childFiles = children.reduce((s, c) => s + (c.file_count as number), 0);
      const direct = (tables.run_files ?? []).filter((f) => f.area_id === parent.id).length;
      expect(parent.file_count, parent.path as string).toBe(direct + childFiles);
    }
  });

  test('run_files: the HEAD snapshot with classes, lines, areas and modules', () => {
    const files = new Map((tables.run_files ?? []).map((f) => [f.path, f]));
    expect(files.size).toBe(31);
    expect(files.get('src/api/routes.ts')).toMatchObject({
      file_class: 'source',
      line_count: 10,
      area_id: areaId('src/api'),
      module_area_id: areaId('src/api'),
    });
    expect(files.get('src/ui/fmt/f07.ts')).toMatchObject({
      line_count: 3,
      area_id: areaId('src/ui/fmt'),
      module_area_id: areaId('src/ui'),
    });
    expect(files.get('src/ui/view.ts')?.line_count).toBe(9);
    expect(files.get('dist/bundle.js')).toMatchObject({ file_class: 'generated', area_id: 1 });
    expect(files.get('yarn.lock')?.file_class).toBe('lockfile');
    expect(files.get('README.md')).toMatchObject({
      file_class: 'docs',
      area_id: 0,
      module_area_id: 0,
    });
    expect(files.get('test/server.test.ts')?.file_class).toBe('test');
    expect(files.has('src/api/handlers.ts')).toBe(false);
  });

  test('run_area_person_stats: area x person totals incl. merged PRs', () => {
    const find = (path: string, key: string) =>
      tables.run_area_person_stats?.find(
        (r) => r.area_id === areaId(path) && r.person_id === person(key),
      );
    expectColumns(find('src/api', 'ada'), {
      commits: 2,
      lines_added_effective: 12,
      lines_deleted_effective: 2,
      prs_merged: 0,
      first_at: new Date('2024-01-01T09:00:00Z'),
      last_at: new Date('2024-01-08T09:00:00Z'),
      surviving_lines: 0,
    });
    expectColumns(find('src/ui', 'ada'), {
      commits: 4,
      lines_added_effective: 75.5,
      lines_deleted_effective: 0,
      prs_merged: 1, // PR 1 touches src/ui/search.ts
    });
    expectColumns(find('docs', 'ada'), { commits: 1, lines_added_effective: 3, prs_merged: 1 });
    expectColumns(find('', 'ada'), { prs_merged: 2 });
    expectColumns(find('src/ui', 'cat'), { commits: 2, lines_added_effective: 6, prs_merged: 1 });
    expect(find('src/api', 'cat')).toBeUndefined();
  });

  test('run_person_weekly: additive columns by ISO week, only non-empty weeks', () => {
    expectColumns(weeklyOf('ada', '2024-01-01'), {
      commits: 3,
      lines_added_effective: 89.5,
      lines_deleted_effective: 0,
      lines_added_ownership: 83.5,
      churn_lines: 6,
      prs_merged: 1,
      prs_merged_feat: 1,
      issues_closed: 1,
      issues_closed_weighted: 1 + Math.log2(6),
      reviews_approval_only: 1,
      surviving_lines: 0,
    });
    expectColumns(weeklyOf('ada', '2024-01-08'), {
      commits: 2,
      lines_added_effective: 4,
      lines_deleted_effective: 2,
      prs_opened: 1,
      prs_merged: 1,
      prs_merged_docs: 1,
    });
    expectColumns(weeklyOf('bob', '2024-01-01'), {
      commits: 2,
      lines_added_effective: 21.5,
      lines_deleted_effective: 4,
      churn_lines: 3,
      reviews_substantive: 1,
      first_responses: 1,
    });
    expectColumns(weeklyOf('bob', '2024-01-08'), {
      commits: 1,
      prs_opened: 1,
      lines_added_effective: 0,
    });
    expectColumns(weeklyOf('cat', '2024-01-01'), {
      commits: 1,
      lines_added_effective: 6,
      prs_opened: 1,
      prs_merged: 1,
      issues_closed: 1,
    });
    expectColumns(weeklyOf('cat', '2024-01-08'), {
      commits: 1,
      lines_deleted_effective: 2,
      reviews_approval_only: 1,
      first_responses: 1,
    });
    expectColumns(weeklyOf('bot', '2024-01-08'), {
      commits: 1,
      prs_opened: 1,
      prs_merged: 1,
      prs_merged_chore: 1,
    });
    expect(tables.run_person_weekly).toHaveLength(10);
  });

  test('Σ weekly = totals for every additive column; weekly rows = active weeks', () => {
    const additive: [string, string][] = [
      ['commits', 'commits'],
      ['lines_added_effective', 'lines_added_effective'],
      ['lines_deleted_effective', 'lines_deleted_effective'],
      ['lines_added_ownership', 'lines_added_ownership'],
      ['churn_lines', 'churn_lines_self'],
      ['prs_opened', 'prs_opened'],
      ['prs_merged', 'prs_merged'],
      ['reviews_substantive', 'reviews_substantive'],
      ['reviews_approval_only', 'reviews_approval_only'],
      ['first_responses', 'first_responses'],
      ['issues_closed', 'issues_closed'],
      ['issues_closed_weighted', 'issues_closed_weighted'],
    ];
    for (const stats of tables.run_person_stats ?? []) {
      const weeks = (tables.run_person_weekly ?? []).filter((w) => w.person_id === stats.person_id);
      expect(weeks.length).toBe(stats.active_weeks);
      for (const [weeklyKey, totalKey] of additive) {
        const total =
          weeklyKey === 'churn_lines'
            ? (stats.churn_lines_self as number) + (stats.churn_lines_others as number)
            : (stats[totalKey] as number);
        const sum = weeks.reduce((s, w) => s + (w[weeklyKey] as number), 0);
        expect(sum, `${weeklyKey} of person ${stats.person_id}`).toBeCloseTo(total, 4);
      }
    }
  });

  test('run_repo_weekly: the non-bot series add up to the non-bot all-time figures', () => {
    const repo = tables.run_repo_stats?.[0] as Row;
    const weekly = tables.run_repo_weekly ?? [];
    const people = tables.run_person_stats ?? [];
    const humans = people.filter((p) => !p.is_bot);
    const sum = (rows: Row[], key: string) => rows.reduce((s, r) => s + (r[key] as number), 0);
    // Counts equal the stored distinct totals, which already leave bots out.
    expect(sum(weekly, 'commits')).toBe(repo.commits);
    expect(sum(weekly, 'prs_merged')).toBe(repo.prs_merged);
    expect(sum(weekly, 'issues_closed')).toBe(repo.issues_closed);
    expect(sum(weekly, 'reviews_substantive')).toBe(repo.reviews_substantive);
    // Lines are the non-bot share, so they equal the humans' lines (run_repo_stats keeps bot lines).
    expect(sum(weekly, 'lines_added_effective')).toBeCloseTo(
      sum(humans, 'lines_added_effective'),
      6,
    );
    expect(sum(weekly, 'lines_deleted_effective')).toBeCloseTo(
      sum(humans, 'lines_deleted_effective'),
      6,
    );
    // Contributors of a week are the non-bot people with a weekly row in it.
    const botIds = new Set(people.filter((p) => p.is_bot).map((p) => p.person_id));
    for (const row of weekly) {
      const active = (tables.run_person_weekly ?? []).filter(
        (w) => w.week === row.week && !botIds.has(w.person_id),
      );
      expect(row.contributors, `contributors of ${row.week}`).toBe(active.length);
    }
    // Weeks are unique and ordered.
    const weeks = weekly.map((row) => row.week as string);
    expect(weeks).toEqual([...new Set(weeks)].sort());
  });

  test('run_prs: kind and source, areas, effective lines, reverted landing', () => {
    const pr = (n: number) => tables.run_prs?.find((r) => r.pr_number === n);
    expectColumns(pr(1), {
      kind: 'feat',
      kind_source: 'conventional_title',
      primary_area_id: areaId('src/ui'),
      module_area_ids: [areaId('src/ui')],
      lines_effective: 12, // the lockfile does not count
      is_reverted: false,
    });
    expectColumns(pr(2), {
      kind: 'docs',
      kind_source: 'label',
      primary_area_id: areaId('docs'),
      lines_effective: 2,
      is_reverted: true, // its landing commit c7 was reverted by c8
    });
    expectColumns(pr(3), {
      kind: 'other',
      kind_source: 'none',
      primary_area_id: null,
      module_area_ids: [],
      lines_effective: 0,
      is_reverted: false,
    });
    expectColumns(pr(4), { kind: 'chore', kind_source: 'conventional_title', primary_area_id: 0 });
    expect(tables.run_prs).toHaveLength(4);
  });

  test('run_pr_credits: PR author and trailer co-authors of merged PRs; never the merger', () => {
    const credits = (tables.run_pr_credits ?? []).map((r) => [r.pr_number, r.person_id, r.role]);
    expect(credits).toEqual(
      expect.arrayContaining([
        [1, person('cat'), 'author'],
        [1, person('ada'), 'coauthor'],
        [2, person('ada'), 'author'],
        [4, person('bot'), 'author'],
      ]),
    );
    expect(credits).toHaveLength(4);
    expect(credits.some((c) => c[0] === 1 && c[1] === person('bob'))).toBe(false);
  });

  test('run_feature_clusters: repository and per-person clusters with fallback names', () => {
    const clusters = tables.run_feature_clusters ?? [];
    const repoLevel = clusters.filter((c) => c.person_id === null);
    expect(repoLevel.map((c) => [c.id, c.key, c.name, c.name_source, c.pr_numbers])).toEqual([
      [0, 'docs|~', 'Other work in docs', 'fallback', [2]],
      [1, 'src/ui|~', 'Other work in ui', 'fallback', [1]],
    ]);
    const forAda = clusters.filter((c) => c.person_id === person('ada')).map((c) => c.key);
    expect(forAda).toEqual(['docs|~', 'src/ui|~']);
    expect(clusters.filter((c) => c.person_id === person('cat')).map((c) => c.key)).toEqual([
      'src/ui|~',
    ]);
    expect(clusters.some((c) => c.person_id === person('bob'))).toBe(false);
    expect(clusters.some((c) => c.person_id === person('bot'))).toBe(false);
  });

  test('run_area_person_weekly follows the weekly area policy and adds up to the totals', () => {
    const weekly = tables.run_area_person_weekly ?? [];
    // Root, depth <= 2 and modules (with ancestors): everything but the depth-3 area src/ui/fmt.
    // `dist` is covered by the policy but only holds a generated file, so it has no commits.
    const covered = new Set(weekly.map((w) => w.area_id));
    expect(covered.has(areaId('src/ui/fmt'))).toBe(false);
    for (const path of ['', 'docs', 'src', 'src/api', 'src/ui', 'test']) {
      expect(covered.has(areaId(path)), path).toBe(true);
    }
    for (const stats of tables.run_area_person_stats ?? []) {
      if (!covered.has(stats.area_id)) continue;
      const rows = weekly.filter(
        (w) => w.area_id === stats.area_id && w.person_id === stats.person_id,
      );
      const commits = rows.reduce((s, w) => s + (w.commits as number), 0);
      const prs = rows.reduce((s, w) => s + (w.prs_merged as number), 0);
      const added = rows.reduce((s, w) => s + (w.lines_added_effective as number), 0);
      expect(commits).toBe(stats.commits);
      expect(prs).toBe(stats.prs_merged);
      expect(added).toBeCloseTo(stats.lines_added_effective as number, 6);
    }
    const series = (path: string, key: string) =>
      weekly
        .filter((w) => w.area_id === areaId(path) && w.person_id === person(key))
        .map((w) => [w.week, w.commits, w.prs_merged, w.lines_added_effective]);
    expect(series('src/ui', 'ada')).toEqual([
      ['2024-01-01', 3, 1, 73.5], // c1 66 (view + 20 fmt files) + c3 1.5 + c4 6; PR 1 merged Jan 4
      ['2024-01-08', 1, 0, 2],
    ]);
    // PR 2 (docs, merged Jan 9) is a week without a docs commit by ada.
    expect(series('docs', 'ada')).toEqual([
      ['2024-01-01', 1, 0, 3],
      ['2024-01-08', 0, 1, 0],
    ]);
  });

  test('the run keeps running: the stage leaves status and the live pointer to the wrapper', async () => {
    const run = await getRunRecord(db, prepared.runId);
    expect(run?.status).toBe('running');
    const repo = await getRepoRecord(db, TRIO_REPO.id);
    expect(repo?.currentRunId).toBeNull();
    expect(sha('c4')).toHaveLength(40);
  });

  test('re-running the stage yields byte-identical tables', async () => {
    const before = await digestRunTables(db, prepared.runId);
    expect((await executeAggregating(prepared)).status).toBe('done');
    expect(await digestRunTables(db, prepared.runId)).toEqual(before);
    expect(await readRunTables(db, prepared.runId)).toEqual(tables);
  });
});

describe('the acme scenario through the full pipeline', () => {
  test('aggregates, flips and satisfies the invariants', async () => {
    await resetDb(db);
    const repo = await buildAcme();
    const env = await createTestEnv({ db, github: createFakeGithubApi(acmeGithubData(repo)) });
    try {
      await env.serve(repo);
      const { runId } = await requestAnalysis(db, {
        owner: 'Acme',
        name: 'Widgets',
        now: FIXED_NOW,
        cooldownMinutes: 0,
        maxActiveRuns: 20,
      });
      await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
      const result = await driveRun(env.deps, runId);
      expect(result.terminalError).toBeNull();
      const run = await getRunRecord(db, runId);
      expect(run?.status).toBe('ready');
      expect(run?.stages.aggregating?.status).toBe('done');
      expect((await getRepoRecord(db, ACME_REPO.id))?.currentRunId).toBe(runId);

      const tables = await readRunTables(db, runId);
      for (const name of [
        'run_repo_stats',
        'run_files',
        'run_areas',
        'run_area_person_stats',
        'run_area_person_weekly',
        'run_person_stats',
        'run_person_weekly',
        'run_prs',
        'run_pr_credits',
      ]) {
        expect(tables[name]?.length, name).toBeGreaterThan(0);
      }

      // Squash landing: PR 2 is by cat and the squash commit is by "Ada Old" (the merger).
      const people = await db.select().from(schema.people);
      const byGithub = (id: number) => people.find((p) => p.githubUserId === id)?.id;
      const adaId = byGithub(1);
      const catUser = byGithub(3);
      const credits = (tables.run_pr_credits ?? []).filter((c) => c.pr_number === 2);
      expect(credits.map((c) => [c.person_id, c.role])).toContainEqual([catUser, 'author']);
      expect(credits.map((c) => c.person_id)).not.toContain(adaId);
      expect(adaId).toBeDefined();

      // Repo totals exclude bots; per-person lines add up to the repo lines.
      const repoStats = tables.run_repo_stats?.[0] as Row;
      const stats = tables.run_person_stats ?? [];
      expect(stats.filter((s) => s.is_bot)).toHaveLength(1); // dependabot
      expect(repoStats.bots_excluded).toBe(1);
      expect(repoStats.contributors).toBe(stats.filter((s) => !s.is_bot).length);
      const added = stats.reduce((s, r) => s + (r.lines_added_effective as number), 0);
      expect(added).toBeCloseTo(repoStats.lines_added_effective as number, 6);

      // Every module id referenced by a file or PR is a module area.
      const moduleIds = new Set(
        (tables.run_areas ?? []).filter((a) => a.is_module).map((a) => a.id),
      );
      for (const file of tables.run_files ?? [])
        expect(moduleIds.has(file.module_area_id)).toBe(true);

      // Golden file: every run table of the acme run.
      const golden = await readRunTablesForGolden(db, runId);
      if (process.env.UPDATE_GOLDEN === '1') {
        await writeFile(GOLDEN_PATH, `${JSON.stringify(golden, null, 1)}\n`);
      }
      expect(JSON.parse(JSON.stringify(golden))).toEqual(
        JSON.parse(await readFile(GOLDEN_PATH, 'utf8')),
      );

      // Re-running the stage reproduces every table exactly. `aggregating` writes the ownership
      // columns at their defaults, so `analyzing_ownership` runs again after it, as in the pipeline.
      const before = await digestRunTables(db, runId);
      const ctx: StageContext = {
        run: run as NonNullable<typeof run>,
        repo: await getRepoRecord(db, ACME_REPO.id),
        deps: env.deps,
        log: env.deps.logger,
        progress: async () => undefined,
        signal: new AbortController().signal,
        attempt: 1,
        maxAttempts: 5,
      };
      expect((await createAggregating()(ctx)).status).toBe('done');
      expect((await analyzingOwnership(ctx)).status).toBe('done');
      expect(await digestRunTables(db, runId)).toEqual(before);
    } finally {
      await env.close();
      await repo.dispose();
    }
  });
});

describe('small repositories and the weekly area policy', () => {
  const author = { name: 'Ada Lovelace', email: 'ada@example.com' };
  const deepFile = 'a/b/c/d/e/f.ts';

  /** One person, no GitHub activity; `weeks` commits to the same deep file, one per week. */
  async function runDeep(weeks: number): Promise<Record<string, Row[]>> {
    await resetDb(db);
    const repo = await createFixtureRepo(
      Array.from({ length: weeks }, (_, i) => ({
        op: 'commit' as const,
        id: `c${i}`,
        message: `feat: deep ${i}`,
        author,
        at: new Date(Date.UTC(2024, 0, 2 + 7 * i, 9)).toISOString(),
        files: { [deepFile]: `x${i}\ny\n`, ...(i === 0 ? { 'top.ts': 'z\n' } : {}) },
      })),
    );
    const data: FakeGithubData = {
      repo: { id: 9, nodeId: 'R_9', owner: 'deep', name: 'tree' },
      commits: [{ sha: repo.sha('c0'), author: TRIO_USERS.ada }],
      users: [TRIO_USERS.ada],
    };
    const prepared = await runThroughAggregating(repo, data, { owner: 'deep', name: 'tree' });
    try {
      expect((await executeAggregating(prepared)).status).toBe('done');
      return await readRunTables(db, prepared.runId);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  }

  test('a single contributor without any GitHub activity', async () => {
    const tables = await runDeep(1);
    expect(tables.run_prs).toEqual([]);
    expect(tables.run_pr_credits).toEqual([]);
    expect(tables.run_feature_clusters).toEqual([]);
    expect(tables.run_person_stats).toHaveLength(1);
    expectFullRow(tables.run_person_stats?.[0], {
      commits: 1,
      lines_added_effective: 3,
      lines_added_raw: 3,
      lines_by_class: { ...ZERO_CLASSES, source: 3 },
      lines_added_ownership: 3,
      files_touched: 2,
      modules_touched: 2,
      first_contribution_at: new Date('2024-01-02T09:00:00Z'),
      last_contribution_at: new Date('2024-01-02T09:00:00Z'),
      tenure_days: 1,
      active_weeks: 1,
      active_week_ratio: 1,
    });
    expectColumns(tables.run_repo_stats?.[0], {
      contributors: 1,
      bots_excluded: 0,
      commits: 1,
      prs_merged: 0,
      issues_closed: 0,
      modules_count: 2, // the root and `a`
    });
  });

  test('deep non-module areas have no weekly rows; the module and its ancestors do', async () => {
    const tables = await runDeep(2);
    const pathOf = new Map((tables.run_areas ?? []).map((a) => [a.id, a.path as string]));
    const rows = tables.run_area_person_weekly ?? [];
    // Areas: root, a (module, depth 1), a/b (depth 2) are covered; a/b/c, a/b/c/d, a/b/c/d/e are not.
    expect(new Set(rows.map((r) => pathOf.get(r.area_id as number)))).toEqual(
      new Set(['', 'a', 'a/b']),
    );
    expect(rows).toHaveLength(6); // three areas, two weeks
    // Totals still cover every area.
    expect(tables.run_area_person_stats).toHaveLength(6);
    expect(tables.run_areas?.find((a) => a.path === 'a/b/c/d/e')).toMatchObject({
      commits: 2,
      is_module: false,
    });
  });
});

describe('the weekly area writer', () => {
  test('writes more than 150k buffered rows in one burst (no argument-count overflow) and enforces the safety cap', async () => {
    await resetDb(db);
    const repo = await createFixtureRepo([
      {
        op: 'commit',
        id: 'c1',
        message: 'feat: x',
        author: { name: 'Ada', email: 'ada@example.com' },
        files: { 'a.ts': 'x\n' },
      },
    ]);
    const data: FakeGithubData = {
      repo: { id: 11, nodeId: 'R_11', owner: 'bulk', name: 'rows' },
      commits: [{ sha: repo.sha('c1'), author: TRIO_USERS.ada }],
      users: [TRIO_USERS.ada],
    };
    const prepared = await runThroughAggregating(repo, data, { owner: 'bulk', name: 'rows' });
    try {
      const run = await getRunRecord(db, prepared.runId);
      const ctx = {
        run,
        deps: prepared.deps,
        signal: new AbortController().signal,
        attempt: 1,
        maxAttempts: 5,
      } as unknown as StageContext;
      const [person] = await db.select({ id: schema.people.id }).from(schema.people);
      const personId = person?.id as number;
      const rows = Array.from({ length: 200_000 }, (_, i) => ({
        areaId: i % 500,
        personId,
        week: Date.UTC(2020, 0, 6) + Math.floor(i / 500) * 7 * 86_400_000,
        commits: 1,
        prsMerged: 0,
        linesAddedEffective: 1,
        linesDeletedEffective: 0,
      }));
      await db
        .delete(schema.runAreaPersonWeekly)
        .where(eq(schema.runAreaPersonWeekly.runId, prepared.runId));

      const writer = createAreaWeeklyWriter(ctx, { areaWeeklyRowCap: 5_000_000 });
      await writer.write(rows);
      await writer.flush();
      expect(writer.isTruncated()).toBe(false);
      expect(await db.$count(schema.runAreaPersonWeekly)).toBe(200_000);

      await db
        .delete(schema.runAreaPersonWeekly)
        .where(eq(schema.runAreaPersonWeekly.runId, prepared.runId));
      const capped = createAreaWeeklyWriter(ctx, { areaWeeklyRowCap: 150_000 });
      await capped.write(rows);
      await capped.flush();
      expect(capped.isTruncated()).toBe(true);
      expect(await db.$count(schema.runAreaPersonWeekly)).toBe(150_000);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('LLM kinds applied afterwards', () => {
  /** The trio data with every PR's kind hidden: no conventional type, no kind label. */
  function withoutKinds(data: FakeGithubData): FakeGithubData {
    return {
      ...data,
      pullRequests: (data.pullRequests ?? []).map((pr) => ({
        ...pr,
        // `change` is not a Conventional Commit type, so the scope survives and the kind does not.
        title: pr.title.replace(/^(\w+)(\([^)]*\))?(!?:)/, 'change$2$3'),
        labels: (pr.labels ?? []).filter((label) => kindOfLabel(label) === null),
      })),
    };
  }

  async function aggregate(repo: FixtureRepo, data: FakeGithubData) {
    await resetDb(db);
    const prepared = await runThroughAggregating(repo, data, { owner: 'trio', name: 'app' });
    expect((await executeAggregating(prepared)).status).toBe('done');
    return prepared;
  }

  test('give the same tables as aggregating with those kinds up front', async () => {
    const repo = await buildTrio();
    try {
      // Kinds known up front.
      const upfront = await aggregate(repo, trioGithubData(repo));
      const expected = await readRunTablesForGolden(db, upfront.runId);
      await upfront.env.close();
      const kinds = (expected.run_prs ?? []).filter((row) => row.kind !== 'other');

      // Kinds unknown at aggregation, applied afterwards from the same decisions.
      const later = await aggregate(repo, withoutKinds(trioGithubData(repo)));
      try {
        const before = await readRunTablesForGolden(db, later.runId);
        expect((before.run_prs ?? []).every((row) => row.kind === 'other')).toBe(true);
        expect(kinds.length).toBeGreaterThanOrEqual(3);
        const changed = await applyLlmPrKinds(
          db,
          later.runId,
          kinds.map((row) => ({ prNumber: row.pr_number as number, kind: row.kind as string })),
        );
        expect(changed).toBe(kinds.length);
        const actual = await readRunTablesForGolden(db, later.runId);

        expect(Object.keys(actual)).toEqual(Object.keys(expected));
        for (const [table, rows] of Object.entries(expected)) {
          // Only the provenance of a kind differs: label or title there, the summary here.
          const strip = (list: Row[] | undefined) =>
            (list ?? []).map(({ kind_source: _source, ...rest }) => rest);
          expect(strip(actual[table]), table).toEqual(strip(rows));
        }
        // The provenance is recorded.
        expect((actual.run_prs ?? []).filter((row) => row.kind_source === 'llm').length).toBe(
          kinds.length,
        );
        // The scenario covers a bot-only PR, which the repository totals leave out.
        expect(expected.run_repo_stats?.[0]?.prs_by_kind).not.toEqual(
          before.run_repo_stats?.[0]?.prs_by_kind,
        );
      } finally {
        await later.env.close();
      }
    } finally {
      await repo.dispose();
    }
  });
});
