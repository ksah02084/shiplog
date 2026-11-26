// Integration tests of the `analyzing_ownership` stage on fixture repositories.
//
// The trio repository (helpers/trio.ts) is small enough to derive every number by hand. At HEAD it
// has 26 source and test files with 108 lines:
//
//   src/api/routes.ts   10  c1 ada 4 (h1 h4 h5 h6), c5 ada 2 (R2 R3), c2 bob 4 (H1..H4)
//   src/api/server.ts    8  c2 bob
//   test/server.test.ts  5  c2 bob
//   src/ui/view.ts       9  c1 ada 6, c3 ada+bob 1 (w1), c8 ada 2 (w2 w3, re-added after c7)
//   src/ui/search.ts    12  squash c4 of PR 1, credited to cat and ada (not to merger bob)
//   src/ui/fmt/f01..f20 60  c1 ada; the prettier sweep c6 is ignored, so ada keeps the middle lines
//   src/ui/zed.ts        4  c10 zed (unlinked)

import { AppError, type Clock } from '@shiplog/core';
import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRepoRecord, getRunRecord } from '@shiplog/db/worker';
import { claimQueuedRuns } from '@shiplog/db/write';
import type { GitRunner } from '@shiplog/git';
import { createFixtureRepo, type FixtureRepo, type FixtureStep } from '@shiplog/git/testing';
import { createFakeGithubApi, type FakeGithubData } from '@shiplog/github/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { WorkerDeps } from '../src/deps';
import type { StageContext } from '../src/pipeline/types';
import { analyzingOwnership } from '../src/stages/analyzing-ownership';
import { driveRun } from './helpers/drive';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { digestRunTables, readRunTables } from './helpers/run-tables';
import { buildTrio, TRIO_REPO, trioGithubData } from './helpers/trio';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});

type Row = Record<string, unknown>;

/** Shortly after the trio's last commit, so nobody counts as having left (METRICS §7.2). */
const SOON: Clock = { now: () => new Date('2024-01-20T00:00:00Z') };

interface Spy extends GitRunner {
  /** Path of every `git blame` started. */
  blames: string[];
}

/** Counts `git blame` calls and lets a test make chosen paths fail. */
function spyOnGit(base: GitRunner, fail: (path: string) => AppError | null = () => null): Spy {
  const blames: string[] = [];
  return {
    blames,
    async *run(args, opts) {
      if (args[0] === 'blame') {
        const path = args[args.length - 1] as string;
        blames.push(path);
        const error = fail(path);
        if (error) throw error;
      }
      yield* base.run(args, opts);
    },
    runToString: (args, opts) => base.runToString(args, opts),
  };
}

interface Prepared {
  runId: string;
  env: TestEnv;
  deps: WorkerDeps;
  spy: Spy;
  repo: FixtureRepo;
}

interface PrepareOptions {
  config?: Record<string, string>;
  clock?: Clock;
  fail?: (path: string) => AppError | null;
  names?: { owner: string; name: string };
  until?: 'analyzing_ownership' | 'summarizing';
}

/** Runs the pipeline through `analyzing_ownership` (the run stays `running`). */
async function prepare(
  repo: FixtureRepo,
  data: FakeGithubData,
  opts: PrepareOptions = {},
): Promise<Prepared> {
  const names = opts.names ?? { owner: TRIO_REPO.owner, name: TRIO_REPO.name };
  const env = await createTestEnv({
    db,
    github: createFakeGithubApi(data),
    clock: opts.clock ?? SOON,
    config: opts.config,
  });
  await env.serve(repo, names.owner, names.name);
  const spy = spyOnGit(env.deps.git, opts.fail);
  const deps: WorkerDeps = { ...env.deps, git: spy };
  const { runId } = await requestAnalysis(db, {
    ...names,
    now: FIXED_NOW,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
  const result = await driveRun(deps, runId, { until: opts.until ?? 'analyzing_ownership' });
  expect(result.terminalError).toBeNull();
  return { runId, env, deps, spy, repo };
}

/** Completes the run of `prepared` and starts and drives another one on the same repository. */
async function anotherRun(
  prepared: Prepared,
  opts: { config?: WorkerDeps['config']; fail?: (path: string) => AppError | null } = {},
): Promise<Prepared> {
  const { env, repo } = prepared;
  expect(
    (await driveRun(prepared.deps, prepared.runId, { from: 'summarizing' })).terminalError,
  ).toBeNull();
  const spy = spyOnGit(env.deps.git, opts.fail);
  const deps: WorkerDeps = { ...env.deps, git: spy, config: opts.config ?? env.deps.config };
  const { runId } = await requestAnalysis(db, {
    owner: TRIO_REPO.owner,
    name: TRIO_REPO.name,
    now: FIXED_NOW,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
  expect((await driveRun(deps, runId, { until: 'analyzing_ownership' })).terminalError).toBeNull();
  return { runId, env, deps, spy, repo };
}

/** Executes the stage once more by hand (as the stage wrapper would). */
async function executeOwnership({ runId, deps }: Prepared) {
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
  return analyzingOwnership(ctx);
}

function expectColumns(actual: Row | undefined, expected: Row): void {
  expect(actual, 'row exists').toBeDefined();
  for (const [key, want] of Object.entries(expected)) {
    const got = actual?.[key];
    if (typeof want === 'number' && !Number.isInteger(want)) expect(got, key).toBeCloseTo(want, 5);
    else expect(got, key).toEqual(want);
  }
}

async function personIds(): Promise<Map<string, number>> {
  const rows = await db.select().from(schema.people);
  const out = new Map<string, number>();
  for (const row of rows) {
    if (row.githubUserId === 1) out.set('ada', row.id);
    if (row.githubUserId === 2) out.set('bob', row.id);
    if (row.githubUserId === 3) out.set('cat', row.id);
    if (row.kind === 'unlinked') out.set('zed', row.id);
    if (row.kind === 'bot') out.set('bot', row.id);
  }
  return out;
}

const OWNERSHIP_FILES = [
  'src/api/routes.ts',
  'src/api/server.ts',
  'src/ui/search.ts',
  'src/ui/view.ts',
  'src/ui/zed.ts',
  'test/server.test.ts',
  ...Array.from({ length: 20 }, (_, i) => `src/ui/fmt/f${String(i + 1).padStart(2, '0')}.ts`),
].sort();

describe('the trio repository, hand-computed', () => {
  let prepared: Prepared;
  let tables: Record<string, Row[]>;
  let who: Map<string, number>;

  beforeAll(async () => {
    await resetDb(db);
    const repo = await buildTrio();
    prepared = await prepare(repo, trioGithubData(repo));
    tables = await readRunTables(db, prepared.runId);
    who = await personIds();
  });
  afterAll(async () => {
    await prepared.env.close();
    await prepared.repo.dispose();
  });

  const stats = (key: string) => tables.run_person_stats?.find((r) => r.person_id === who.get(key));
  const area = (path: string) => tables.run_areas?.find((r) => r.path === path);
  const weekly = (key: string, week: string) =>
    tables.run_person_weekly?.find((r) => r.person_id === who.get(key) && r.week === week);

  test('blames exactly the source and test files, once each', () => {
    expect([...prepared.spy.blames].sort()).toEqual(OWNERSHIP_FILES);
  });

  test('surviving lines: moved edits, co-authors, the squash credit and the ignored sweep', () => {
    // ada: routes 4 + 2, view 6 + 0.5 + 2, search 6 (squash co-credit), fmt 60
    expectColumns(stats('ada'), {
      surviving_lines: 80.5,
      surviving_share: 80.5 / 108,
      survival_rate: 80.5 / 87.5, // lines_added_ownership = 87.5
      modules_top_owner: 1, // src/ui
      modules_sole_knowledge: 0, // no module reaches 200 lines
    });
    // bob: routes 4, server 8, test 5, half of view's w1; not the squash he merged
    expectColumns(stats('bob'), {
      surviving_lines: 17.5,
      surviving_share: 17.5 / 108,
      survival_rate: null, // 18.5 lines added: below 50
      modules_top_owner: 2, // src/api, test
      modules_sole_knowledge: 0,
    });
    expectColumns(stats('cat'), {
      surviving_lines: 6,
      surviving_share: 6 / 108,
      survival_rate: null,
      modules_top_owner: 0,
      modules_sole_knowledge: 0,
    });
    expectColumns(stats('zed'), { surviving_lines: 4, surviving_share: 4 / 108 });
    expectColumns(stats('bot'), { surviving_lines: 0, surviving_share: 0 });
    for (const key of ['rae', 'sam']) {
      const person = tables.run_person_stats?.find((r) => r.person_id === who.get(key));
      if (person) expectColumns(person, { surviving_lines: 0, survival_rate: null });
    }
  });

  test('surviving shares of all people add up to 1 with nothing unattributed', () => {
    const shares = (tables.run_person_stats ?? []).reduce(
      (sum, r) => sum + (r.surviving_share as number),
      0,
    );
    expect(shares).toBeCloseTo(1, 9);
    expectColumns(tables.run_repo_stats?.[0], {
      ownership_lines_total: 108,
      surviving_lines_attributed: 108,
      modules_at_risk: 0,
    });
  });

  test('surviving lines by authoring week', () => {
    expectColumns(weekly('ada', '2024-01-01'), { surviving_lines: 76.5 }); // c1 70, c3 0.5, c4 6
    expectColumns(weekly('ada', '2024-01-08'), { surviving_lines: 4 }); // c5 2, c8 2
    expectColumns(weekly('bob', '2024-01-01'), { surviving_lines: 17.5 });
    expectColumns(weekly('cat', '2024-01-01'), { surviving_lines: 6 });
    expectColumns(weekly('zed', '2024-01-08'), { surviving_lines: 4 });
    // Every non-empty week keeps its other columns: the weekly sum equals the person total.
    for (const key of ['ada', 'bob', 'cat', 'zed']) {
      const sum = (tables.run_person_weekly ?? [])
        .filter((r) => r.person_id === who.get(key))
        .reduce((s, r) => s + (r.surviving_lines as number), 0);
      expect(sum, key).toBeCloseTo(stats(key)?.surviving_lines as number, 9);
    }
    expectColumns(weekly('ada', '2024-01-01'), { commits: 3 }); // c1, c3, c4
  });

  test('module rows: bus factor, top owner and risk', () => {
    expectColumns(area('src/api'), {
      surviving_attributed_lines: 18,
      ownership_coverage: 1,
      bus_factor: 1, // bob 12 of 18
      top_owner_person_id: who.get('bob'),
      top_owner_share: 12 / 18,
      top_owner_last_active_at: new Date('2024-01-02T09:00:00Z'), // bob's last change in src/api: c2
      risk: 'none', // under 200 lines
    });
    expectColumns(area('src/ui'), {
      surviving_attributed_lines: 85,
      bus_factor: 1, // ada 74.5 of 85
      top_owner_person_id: who.get('ada'),
      top_owner_share: 74.5 / 85,
      risk: 'none',
    });
    expectColumns(area('test'), {
      bus_factor: 1,
      top_owner_person_id: who.get('bob'),
      top_owner_share: 1,
      surviving_attributed_lines: 5,
    });
    // Modules that hold no source or test lines have no owners.
    for (const path of ['', 'dist', 'docs']) {
      expectColumns(area(path), {
        bus_factor: null,
        top_owner_person_id: null,
        top_owner_share: null,
        risk: 'none',
        ownership_coverage: 1,
      });
    }
  });

  test('plain directories get subtree figures but no bus factor or risk', () => {
    expectColumns(area('src'), {
      surviving_attributed_lines: 103,
      bus_factor: null,
      top_owner_person_id: who.get('ada'),
      top_owner_share: 80.5 / 103,
      risk: 'none',
    });
    expectColumns(area('src/ui/fmt'), {
      surviving_attributed_lines: 60,
      bus_factor: null,
      top_owner_person_id: who.get('ada'),
      top_owner_share: 1,
    });
    expectColumns(area(''), { surviving_attributed_lines: 108 });
  });

  test('run_area_person_stats: surviving lines and shares of the area', () => {
    const find = (path: string, key: string) =>
      tables.run_area_person_stats?.find(
        (r) => r.area_id === area(path)?.id && r.person_id === who.get(key),
      );
    expectColumns(find('src/ui', 'ada'), { surviving_lines: 74.5, surviving_share: 74.5 / 85 });
    expectColumns(find('src/ui', 'cat'), { surviving_lines: 6, surviving_share: 6 / 85 });
    expectColumns(find('src/ui', 'bob'), { surviving_lines: 0.5 });
    expectColumns(find('src/api', 'bob'), { surviving_lines: 12, surviving_share: 12 / 18 });
    expectColumns(find('', 'ada'), { surviving_lines: 80.5, surviving_share: 80.5 / 108 });
    // Existing columns survive the update.
    expect(find('src/api', 'bob')?.commits).toBe(1);
  });

  test('the run records a full method and complete coverage', async () => {
    const run = await getRunRecord(db, prepared.runId);
    expect(run?.ownershipMethod).toBe('full');
    expect(run?.ownershipCoverage).toBe(1);
    expect(run?.stages.analyzing_ownership?.status).toBe('done');
    expect(run?.warnings).toEqual([]);
  });

  test('caches one row per blamed blob', async () => {
    const files = await db.select().from(schema.blameFiles);
    expect(files).toHaveLength(26);
    expect(new Set(files.map((f) => f.blameVersion)).size).toBe(1);
    expect(files.every((f) => f.status === 'ok')).toBe(true);
    const segments = await db.select().from(schema.blameSegments);
    const lines = segments.reduce((sum, s) => sum + s.lineCount, 0);
    expect(lines).toBe(108);
  });

  test('a second execution blames nothing and leaves the tables byte-identical', async () => {
    const before = await digestRunTables(db, prepared.runId);
    const calls = prepared.spy.blames.length;
    expect((await executeOwnership(prepared)).status).toBe('done');
    expect(prepared.spy.blames).toHaveLength(calls);
    expect(await digestRunTables(db, prepared.runId)).toEqual(before);
    expect(await readRunTables(db, prepared.runId)).toEqual(tables);
  });

  test('a new commit re-blames only the changed blob, and the ignore-revs set drives the version', async () => {
    const { repo, env } = prepared;
    // Finish the first run so that the next request starts a new one.
    expect(
      (await driveRun(prepared.deps, prepared.runId, { from: 'summarizing' })).terminalError,
    ).toBeNull();
    await repo.apply([
      {
        op: 'commit',
        id: 'c11',
        message: 'feat: more server',
        author: { name: 'Cat Coder', email: 'cat@example.com' },
        at: '2024-01-15T10:00:00Z',
        files: { 'src/api/server.ts': `${'s1\n'.repeat(8)}extra\n` },
      },
    ]);
    await env.serve(repo, TRIO_REPO.owner, TRIO_REPO.name);
    const spy = spyOnGit(env.deps.git);
    const deps = { ...env.deps, git: spy };
    const github = createFakeGithubApi(trioGithubData(repo));
    const next = await requestAnalysis(db, {
      owner: TRIO_REPO.owner,
      name: TRIO_REPO.name,
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
    const result = await driveRun({ ...deps, github }, next.runId, {
      until: 'analyzing_ownership',
    });
    expect(result.terminalError).toBeNull();
    expect(spy.blames).toEqual(['src/api/server.ts']);

    const after = await readRunTables(db, next.runId);
    const ownerRows = (key: string) =>
      after.run_person_stats?.find((r) => r.person_id === who.get(key));
    // server.ts is now 9 lines: bob's 8 lines were rewritten by the new content (s1 x8), one new by cat.
    expect(ownerRows('cat')?.surviving_lines).toBeGreaterThan(6);
    const blamed = await db.select().from(schema.blameFiles);
    expect(blamed.filter((f) => f.path === 'src/api/server.ts')).toHaveLength(1);
    expect(blamed.every((f) => f.status === 'ok')).toBe(true);
    prepared = { ...prepared, runId: next.runId, deps, spy };
  });

  test('another ignore-revs set changes blame_version: everything is blamed again, old rows go', async () => {
    const { repo, env } = prepared;
    await repo.apply([
      {
        op: 'commit',
        id: 'ignore',
        message: 'chore: ignore a revision',
        at: '2024-01-16T10:00:00Z',
        files: { '.git-blame-ignore-revs': `# fix\n${repo.sha('c7')}\n` },
      },
    ]);
    await env.serve(repo, TRIO_REPO.owner, TRIO_REPO.name);
    const before = await db.select().from(schema.blameFiles);
    expect(
      (await driveRun(prepared.deps, prepared.runId, { from: 'summarizing' })).terminalError,
    ).toBeNull();
    const spy = spyOnGit(env.deps.git);
    const github = createFakeGithubApi(trioGithubData(repo));
    const next = await requestAnalysis(db, {
      owner: TRIO_REPO.owner,
      name: TRIO_REPO.name,
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
    const deps = { ...env.deps, git: spy, github };
    expect(
      (await driveRun(deps, next.runId, { until: 'analyzing_ownership' })).terminalError,
    ).toBeNull();
    expect([...spy.blames].sort()).toEqual(OWNERSHIP_FILES);
    const after = await db.select().from(schema.blameFiles);
    expect(after).toHaveLength(26);
    expect(new Set(after.map((f) => f.blameVersion)).size).toBe(1);
    expect(after[0]?.blameVersion).not.toBe(before[0]?.blameVersion);
  });
});

describe('the orphaned risk', () => {
  test('modules whose top owner has left for more than 180 days are orphaned', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const late: Clock = { now: () => new Date('2026-03-01T00:00:00Z') };
    const prepared = await prepare(repo, trioGithubData(repo), { clock: late });
    try {
      const tables = await readRunTables(db, prepared.runId);
      const risky = (tables.run_areas ?? []).filter((a) => a.risk === 'orphaned');
      expect(risky.map((a) => a.path)).toEqual(['src/api', 'src/ui', 'test']);
      expect(tables.run_repo_stats?.[0]?.modules_at_risk).toBe(3);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('a single owner of a large module', () => {
  test('is flagged single_owner from 200 lines on', async () => {
    await resetDb(db);
    const lines = (n: number, p: string) =>
      Array.from({ length: n }, (_, i) => `${p}${i}\n`).join('');
    const author = { name: 'Ada Lovelace', email: 'ada@example.com' };
    const repo = await createFixtureRepo([
      {
        op: 'commit',
        message: 'feat: big',
        author,
        at: '2024-01-02T10:00:00Z',
        files: { 'src/big.ts': lines(250, 'b'), 'src/small.ts': lines(10, 's') },
      },
    ]);
    const data: FakeGithubData = {
      repo: { id: 99, nodeId: 'R_99', owner: 'solo', name: 'repo' },
      users: [],
      commits: [],
      pullRequests: [],
      issues: [],
    };
    const prepared = await prepare(repo, data, { names: { owner: 'solo', name: 'repo' } });
    try {
      const tables = await readRunTables(db, prepared.runId);
      expectColumns(
        tables.run_areas?.find((a) => a.path === 'src'),
        {
          ownership_lines: 260,
          bus_factor: 1,
          top_owner_share: 1,
          risk: 'single_owner',
          surviving_attributed_lines: 260,
        },
      );
      expectColumns(tables.run_repo_stats?.[0], { modules_at_risk: 1, modules_count: 1 });
      expectColumns(tables.run_person_stats?.[0], {
        surviving_lines: 260,
        survival_rate: 1, // 260 added, 260 alive
        surviving_share: 1,
      });
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('lines of commits outside the scanned history', () => {
  test('stay unattributed; shares of people plus the rest add up to 1', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    // The newest 8 of the 10 reachable commits are scanned: c1 and c2 are not.
    const prepared = await prepare(repo, trioGithubData(repo), { config: { MAX_COMMITS: '8' } });
    try {
      const tables = await readRunTables(db, prepared.runId);
      const who = await personIds();
      const stats = (key: string) =>
        tables.run_person_stats?.find((r) => r.person_id === who.get(key));
      // Attributed: c3 (ada, bob 1 line each half), c4 (ada 6, cat 6), c5 and c8 (ada 4), zed 4.
      expectColumns(stats('ada'), { surviving_lines: 10.5 });
      expectColumns(stats('bob'), { surviving_lines: 0.5 });
      expectColumns(stats('cat'), { surviving_lines: 6 });
      const repoStats = tables.run_repo_stats?.[0] as Row;
      expectColumns(repoStats, { ownership_lines_total: 108, surviving_lines_attributed: 21 });
      const shares = (tables.run_person_stats ?? []).reduce(
        (sum, r) => sum + (r.surviving_share as number),
        0,
      );
      const unattributed =
        ((repoStats.ownership_lines_total as number) -
          (repoStats.surviving_lines_attributed as number)) /
        (repoStats.ownership_lines_total as number);
      expect(unattributed).toBeCloseTo(87 / 108, 9);
      expect(shares + unattributed).toBeCloseTo(1, 9);
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.ownershipMethod).toBe('full');
      expect(run?.ownershipCoverage).toBe(1);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('scale guardrails', () => {
  test('low caps sample the files: sampled method, coverage below 1, deterministic, warned', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const prepared = await prepare(repo, trioGithubData(repo), {
      config: { BLAME_MAX_FILES: '10' },
      until: 'summarizing',
    });
    try {
      expect(prepared.spy.blames).toHaveLength(10);
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.status).toBe('partial');
      expect(run?.ownershipMethod).toBe('sampled');
      expect(run?.ownershipCoverage).toBeGreaterThan(0);
      expect(run?.ownershipCoverage).toBeLessThan(1);
      expect(run?.stages.analyzing_ownership?.status).toBe('degraded');
      expect(run?.warnings.map((w) => w.code)).toEqual(['ownership_sampled', 'summaries_disabled']);

      const tables = await readRunTables(db, prepared.runId);
      const repoStats = tables.run_repo_stats?.[0] as Row;
      // Extrapolated per module, so attributed lines never exceed the lines at HEAD.
      expect(repoStats.surviving_lines_attributed as number).toBeLessThanOrEqual(108 + 1e-9);
      const shares = (tables.run_person_stats ?? []).reduce(
        (sum, r) => sum + (r.surviving_share as number),
        0,
      );
      expect(shares).toBeLessThanOrEqual(1 + 1e-9);
      const root = tables.run_areas?.find((a) => a.path === '');
      expect(root?.ownership_coverage).toBeCloseTo(run?.ownershipCoverage as number, 9);
      // Extrapolation never pushes an area past its own size, nor a share past 1.
      for (const area of tables.run_areas ?? []) {
        expect(area.surviving_attributed_lines as number, area.path as string).toBeLessThanOrEqual(
          (area.ownership_lines as number) + 1e-9,
        );
      }
      for (const pair of tables.run_area_person_stats ?? []) {
        expect(pair.surviving_share as number).toBeLessThanOrEqual(1 + 1e-9);
      }

      // The same run id gives the same sample and the same tables.
      const before = await digestRunTables(db, prepared.runId);
      await executeOwnership(prepared);
      expect(prepared.spy.blames).toHaveLength(10);
      expect(await digestRunTables(db, prepared.runId)).toEqual(before);

      // A different run of the same repository chooses the same sample: nothing to blame.
      const second = await anotherRun(prepared);
      expect(second.spy.blames).toEqual([]);
      const again = await getRunRecord(db, second.runId);
      expect(again?.ownershipMethod).toBe('sampled');
      expect(again?.ownershipCoverage).toBe(run?.ownershipCoverage);
      expect(again?.warnings.map((w) => w.code)).toEqual(['ownership_sampled']);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });

  test('a file that times out is recorded, warned about and retried only with a larger budget', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const slow = 'src/api/server.ts';
    const prepared = await prepare(repo, trioGithubData(repo), {
      fail: (path) => (path === slow ? new AppError('GIT_TIMEOUT', 'blame timed out') : null),
      until: 'summarizing',
    });
    try {
      const run = await getRunRecord(db, prepared.runId);
      // The run still completes, flagged as partial.
      expect(run?.status).toBe('partial');
      expect(run?.warnings.map((w) => w.code)).toEqual([
        'blame_files_timed_out',
        'summaries_disabled',
      ]);
      expect(run?.warnings[0]?.data).toEqual({ files: 1 });
      expect(run?.stages.analyzing_ownership?.status).toBe('degraded');
      expect(run?.ownershipMethod).toBe('full');
      expect(run?.ownershipCoverage).toBeCloseTo(100 / 108, 5);
      const [row] = await db
        .select()
        .from(schema.blameFiles)
        .where(and(eq(schema.blameFiles.path, slow)));
      expect(row).toMatchObject({ status: 'timeout', durationMs: 30_000 }); // the budget it hit
      const tables = await readRunTables(db, prepared.runId);
      const who = await personIds();
      // server.ts (8 lines of bob) is missing from the figures.
      expectColumns(
        tables.run_person_stats?.find((r) => r.person_id === who.get('bob')),
        { surviving_lines: 9.5 },
      );
      expectColumns(
        tables.run_areas?.find((a) => a.path === 'src/api'),
        {
          ownership_coverage: 10 / 18,
        },
      );

      // The timeout is remembered with its budget: the next run does not repeat it ...
      const second = await anotherRun(prepared);
      expect(second.spy.blames).toEqual([]);
      const secondRun = await getRunRecord(db, second.runId);
      expect(secondRun?.ownershipCoverage).toBeCloseTo(100 / 108, 9);

      // ... until the budget is larger, when the file is blamed once more.
      const roomier = {
        ...prepared.env.deps.config,
        blameFileTimeoutMs: prepared.env.deps.config.blameFileTimeoutMs + 1,
      };
      const retry: Prepared = {
        ...second,
        deps: { ...prepared.env.deps, git: spyOnGit(prepared.env.deps.git), config: roomier },
      };
      expect((await executeOwnership(retry)).status).toBe('done');
      expect((retry.deps.git as Spy).blames).toEqual([slow]);
      const [again] = await db
        .select()
        .from(schema.blameFiles)
        .where(eq(schema.blameFiles.path, slow));
      expect(again?.status).toBe('ok');
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });

  test('a failure of every file is a failure of the stage, not a silent empty result', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const env = await createTestEnv({
      db,
      github: createFakeGithubApi(trioGithubData(repo)),
      clock: SOON,
    });
    try {
      await env.serve(repo, TRIO_REPO.owner, TRIO_REPO.name);
      const spy = spyOnGit(env.deps.git, () => new AppError('GIT_FAILED', 'git is broken'));
      const { runId } = await requestAnalysis(db, {
        owner: TRIO_REPO.owner,
        name: TRIO_REPO.name,
        now: FIXED_NOW,
        cooldownMinutes: 0,
        maxActiveRuns: 20,
      });
      await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
      const result = await driveRun({ ...env.deps, git: spy }, runId, {
        until: 'analyzing_ownership',
      });
      expect(result.terminalError?.code).toBe('GIT_FAILED');
    } finally {
      await env.close();
      await repo.dispose();
    }
  });
});

describe('failures of single files and of the time budget', () => {
  test('a few files that git rejects only lower the coverage', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const bad = 'src/api/server.ts';
    const prepared = await prepare(repo, trioGithubData(repo), {
      fail: (path) => (path === bad ? new AppError('GIT_FAILED', 'git blame failed') : null),
    });
    try {
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.stages.analyzing_ownership?.status).toBe('done');
      expect(run?.warnings).toEqual([]);
      expect(run?.ownershipCoverage).toBeCloseTo(100 / 108, 9);
      const [row] = await db
        .select()
        .from(schema.blameFiles)
        .where(eq(schema.blameFiles.path, bad));
      expect(row?.status).toBe('error');
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });

  test('when the stage budget runs out, blames in flight finish and the rest is extrapolated', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    // Every blame "takes" two seconds of the fake clock; the budget is five, one blame at a time.
    let now = SOON.now().getTime();
    const clock: Clock = { now: () => new Date(now) };
    const prepared = await prepare(repo, trioGithubData(repo), {
      clock,
      config: { BLAME_STAGE_BUDGET_MS: '5000', BLAME_CONCURRENCY: '1' },
      fail: () => {
        now += 2000;
        return null;
      },
      until: 'summarizing',
    });
    try {
      // Started at 0, 2 and 4 seconds; the fourth start (6 s) is past the budget.
      expect(prepared.spy.blames).toHaveLength(3);
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.status).toBe('partial');
      expect(run?.ownershipMethod).toBe('sampled');
      expect(run?.ownershipCoverage).toBeGreaterThan(0);
      expect(run?.ownershipCoverage).toBeLessThan(1);
      expect(run?.warnings.map((w) => w.code)).toEqual([
        'ownership_budget_exceeded',
        'summaries_disabled',
      ]);
      expect(run?.warnings[0]?.data).toMatchObject({ notAnalyzed: 23, blamedFiles: 3 });
      const tables = await readRunTables(db, prepared.runId);
      for (const area of tables.run_areas ?? []) {
        expect(area.surviving_attributed_lines as number).toBeLessThanOrEqual(
          (area.ownership_lines as number) + 1e-9,
        );
      }
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('the ignore-revs file of HEAD', () => {
  test('lines that are not shas of the repository do not fail the run', async () => {
    await resetDb(db);
    const author = { name: 'Ada Lovelace', email: 'ada@example.com' };
    const repo = await createFixtureRepo([
      {
        op: 'commit',
        id: 'c1',
        message: 'feat: files',
        author,
        at: '2024-01-02T10:00:00Z',
        files: {
          'src/a.ts': 'one\ntwo\nthree\n',
          // A SHA-256 name in a SHA-1 repository, an abbreviation, and a SHA-1 name of no commit.
          '.git-blame-ignore-revs': `# ignored\n${'a'.repeat(64)}\n${'b'.repeat(12)}\n${'c'.repeat(40)}\n`,
        },
      },
    ]);
    const data: FakeGithubData = {
      repo: { id: 77, nodeId: 'R_77', owner: 'ign', name: 'revs' },
      users: [],
      commits: [],
      pullRequests: [],
      issues: [],
    };
    const prepared = await prepare(repo, data, { names: { owner: 'ign', name: 'revs' } });
    try {
      expect(prepared.spy.blames).toEqual(['src/a.ts']);
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.stages.analyzing_ownership?.status).toBe('done');
      const tables = await readRunTables(db, prepared.runId);
      expectColumns(tables.run_person_stats?.[0], { surviving_lines: 3 });
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('cancellation', () => {
  test('an aborted signal stops the stage with ABORTED and writes nothing', async () => {
    await resetDb(db);
    const repo = await buildTrio();
    const prepared = await prepare(repo, trioGithubData(repo), { until: 'summarizing' });
    try {
      await db.delete(schema.blameFiles);
      const run = await getRunRecord(db, prepared.runId);
      const controller = new AbortController();
      controller.abort();
      const ctx: StageContext = {
        run: run as NonNullable<typeof run>,
        repo: await getRepoRecord(db, (run as NonNullable<typeof run>).repoId as number),
        deps: prepared.deps,
        log: prepared.deps.logger,
        progress: async () => undefined,
        signal: controller.signal,
        attempt: 1,
        maxAttempts: 5,
      };
      await expect(analyzingOwnership(ctx)).rejects.toMatchObject({ code: 'ABORTED' });
      expect(await db.select().from(schema.blameFiles)).toHaveLength(0);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});

describe('paths git cannot address', () => {
  test('non-UTF-8 names are skipped and lower the coverage', async () => {
    await resetDb(db);
    const repo = await createFixtureRepo([
      { op: 'commit', message: 'plain', files: { 'plain.ts': 'a\nb\nc\n' } },
    ] satisfies FixtureStep[]);
    const blob = (await repo.git(['hash-object', '-w', '--stdin'], { input: 'x\ny\n' })).trim();
    const plain = (await repo.git(['rev-parse', 'HEAD:plain.ts'])).trim();
    const entry = (mode: string, sha: string, name: Buffer) =>
      Buffer.concat([Buffer.from(`${mode} blob ${sha}\t`), name, Buffer.from([0])]);
    const tree = (
      await repo.git(['mktree', '-z'], {
        input: Buffer.concat([
          entry('100644', blob, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x73])),
          entry('100644', plain, Buffer.from('plain.ts')),
        ]),
      })
    ).trim();
    const head = (await repo.git(['commit-tree', tree, '-p', 'HEAD', '-m', 'raw names'])).trim();
    await repo.git(['update-ref', 'refs/heads/main', head]);
    const data: FakeGithubData = {
      repo: { id: 55, nodeId: 'R_55', owner: 'raw', name: 'names' },
      users: [],
      commits: [],
      pullRequests: [],
      issues: [],
    };
    const prepared = await prepare(repo, data, { names: { owner: 'raw', name: 'names' } });
    try {
      expect(prepared.spy.blames).toEqual(['plain.ts']);
      const rows = await db.select().from(schema.blameFiles);
      expect(rows.map((r) => [r.path, r.status]).sort()).toEqual([
        ['caf\\351.ts', 'skipped'],
        ['plain.ts', 'ok'],
      ]);
      const run = await getRunRecord(db, prepared.runId);
      expect(run?.ownershipCoverage).toBeCloseTo(3 / 5, 5);
      expect(run?.ownershipMethod).toBe('full');
      // Skipped files are not re-examined by a second execution.
      await executeOwnership(prepared);
      expect(prepared.spy.blames).toEqual(['plain.ts']);
    } finally {
      await prepared.env.close();
      await repo.dispose();
    }
  });
});
