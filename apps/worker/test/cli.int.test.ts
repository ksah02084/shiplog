// The operator CLI (ROADMAP Task 16): `repo:delete`, `run:full`, `run:status`, tested through
// `runCli` over real Postgres and a real bare clone, plus one test through the actual entry point
// to check argument passing, exit codes and the config path.

import { execFile } from 'node:child_process';
import { access, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import * as schema from '@shiplog/db/schema';
import { buildHttpEtag, resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRunRecord } from '@shiplog/db/worker';
import type { FixtureRepo } from '@shiplog/git/testing';
import { createFakeGithubApi } from '@shiplog/github/testing';
import { eq, getTableName, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { type CliContext, EXIT, runCli } from '../src/cli';
import { repoDirFor } from '../src/stages/support';
import { ACME_REPO, acmeGithubData, buildAcme } from './helpers/acme';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { analyze } from './helpers/incremental';

const execFileAsync = promisify(execFile);

let db: Db;
let env: TestEnv | null = null;
let repo: FixtureRepo | null = null;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});
beforeEach(() => resetDb(db));
afterEach(async () => {
  await env?.close();
  env = null;
  await repo?.dispose();
  repo = null;
});

/** Acme analyzed once, so there are rows, runs and a clone to act on. */
async function analyzed(config?: Record<string, string>) {
  repo = await buildAcme();
  env = await createTestEnv({
    db,
    github: createFakeGithubApi(acmeGithubData(repo)),
    config,
  });
  await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
  await analyze(env.deps, ACME_REPO);
  return env;
}

function cli(testEnv: TestEnv, removeDir?: CliContext['removeDir']) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) };
  const ctx: Omit<CliContext, 'io'> = {
    db,
    config: testEnv.deps.config,
    clock: { now: () => FIXED_NOW },
    ...(removeDir ? { removeDir } : {}),
  };
  return {
    run: (...argv: string[]) => runCli(argv, io, async () => ctx),
    stdout: () => out.join(''),
    stderr: () => err.join(''),
  };
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Row counts of every table that holds repository data, by table name. */
async function dataRows(): Promise<Record<string, number>> {
  const tables = [
    schema.repos,
    schema.repoNames,
    schema.runs,
    schema.runEvents,
    schema.commits,
    schema.commitAuthors,
    schema.fileChanges,
    schema.blobStats,
    schema.blameFiles,
    schema.blameSegments,
    schema.personAliases,
    schema.pullRequests,
    schema.prReviews,
    schema.prFiles,
    schema.prCommits,
    schema.issues,
    schema.runFiles,
    schema.runAreas,
    schema.runPersonStats,
    schema.runPersonWeekly,
    schema.runPrs,
    schema.runRepoStats,
    schema.httpEtags,
  ];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ${table}`);
    counts[getTableName(table)] = row?.n ?? 0;
  }
  return counts;
}

describe('repo:delete', () => {
  test('removes every database row of the repository and its bare clone', async () => {
    const e = await analyzed();
    const dir = repoDirFor(e.deps.config.dataDir, ACME_REPO.id);
    expect(await exists(dir)).toBe(true);
    // The real GitHub client caches repository metadata by its conditional-request key.
    await db
      .insert(schema.httpEtags)
      .values([
        buildHttpEtag({ key: 'get /repos/acme/widgets' }),
        buildHttpEtag({ key: 'get /repos/other/thing' }),
      ]);
    const before = await dataRows();
    for (const [table, count] of Object.entries(before)) expect(count, table).toBeGreaterThan(0);
    // Left behind by an interrupted clone.
    await execFileAsync('cp', ['-R', dir, `${dir}.tmp-abc123`]);

    const c = cli(e);
    expect(await c.run('repo:delete', 'ACME/Widgets')).toBe(EXIT.ok);

    expect(await exists(dir)).toBe(false);
    expect(await exists(`${dir}.tmp-abc123`)).toBe(false);
    const after = await dataRows();
    // The conditional-request entry of another repository stays.
    const { http_etags: etags, ...rest } = after;
    expect(etags).toBe(1);
    for (const [table, count] of Object.entries(rest)) expect(count, table).toBe(0);
    expect(c.stdout()).toContain('Deleted acme/widgets');
    // Global rows (people, the email cache) are not the repository's.
    expect((await db.select().from(schema.people)).length).toBeGreaterThan(0);
  });

  test('accepts the other spellings of a repository and leaves other repositories alone', async () => {
    const e = await analyzed();
    // A second, unrelated repository.
    const [other] = await db
      .insert(schema.repos)
      .values({
        id: 1,
        nodeId: 'R_1',
        owner: 'other',
        name: 'thing',
        defaultBranch: 'main',
        isPrivate: false,
        isFork: false,
        isArchived: false,
        sizeKb: 1,
        ghCreatedAt: FIXED_NOW,
      })
      .returning();
    await db.insert(schema.repoNames).values({
      ownerLower: 'other',
      nameLower: 'thing',
      repoId: other?.id ?? 0,
      lastSeenAt: FIXED_NOW,
    });

    const c = cli(e);
    expect(await c.run('repo:delete', 'https://github.com/acme/widgets')).toBe(EXIT.ok);
    expect((await db.select().from(schema.repos)).map((r) => r.owner)).toEqual(['other']);
  });

  test('an unknown repository is exit 3 and deletes nothing', async () => {
    const e = await analyzed();
    const before = await dataRows();
    const c = cli(e);
    expect(await c.run('repo:delete', 'nobody/nothing')).toBe(EXIT.notFound);
    expect(c.stderr()).toContain('No stored repository nobody/nothing');
    expect(await dataRows()).toEqual(before);
  });

  test('refuses while a run is active, unless --force', async () => {
    const e = await analyzed();
    const queued = await requestAnalysis(db, {
      ...ACME_REPO,
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    const dir = repoDirFor(e.deps.config.dataDir, ACME_REPO.id);
    const before = await dataRows();
    const c = cli(e);

    expect(await c.run('repo:delete', 'acme/widgets')).toBe(EXIT.conflict);
    expect(c.stderr()).toContain(queued.runId);
    expect(c.stderr()).toContain('--force');
    expect(await dataRows()).toEqual(before);
    expect(await exists(dir)).toBe(true);

    expect(await c.run('repo:delete', 'acme/widgets', '--force')).toBe(EXIT.ok);
    expect(await getRunRecord(db, queued.runId)).toBeNull();
    expect(await exists(dir)).toBe(false);
  });

  test('removes the clone before the rows; when that fails nothing is deleted and the error is clear', async () => {
    const e = await analyzed();
    const dir = repoDirFor(e.deps.config.dataDir, ACME_REPO.id);
    const before = await dataRows();
    const seen: { dir: string; reposThen: number }[] = [];
    const failing = cli(e, async (path) => {
      seen.push({ dir: path, reposThen: (await db.select().from(schema.repos)).length });
      throw new Error('EACCES: permission denied');
    });

    expect(await failing.run('repo:delete', 'acme/widgets')).toBe(EXIT.failure);

    expect(failing.stderr()).toContain(
      `Could not remove the clone at ${dir}: EACCES: permission denied`,
    );
    expect(failing.stderr()).toContain('Nothing was deleted from the database');
    expect(seen).toEqual([{ dir, reposThen: 1 }]);
    expect(await dataRows()).toEqual(before);
    expect(await exists(dir)).toBe(true);

    // Fixed: the same command now succeeds, and the clone went while the rows still existed.
    const order: number[] = [];
    const working = cli(e, async (path) => {
      order.push((await db.select().from(schema.repos)).length);
      await rm(path, { recursive: true, force: true });
    });
    expect(await working.run('repo:delete', 'acme/widgets')).toBe(EXIT.ok);
    expect(order[0]).toBe(1);
    expect(await exists(dir)).toBe(false);
    expect((await db.select().from(schema.repos)).length).toBe(0);
  });

  test('the usage text says --force is for a stopped worker', async () => {
    const e = await analyzed();
    const c = cli(e);
    expect(await c.run('--help')).toBe(EXIT.ok);
    expect(c.stdout()).toContain('use --force only');
    expect(c.stdout()).toContain('with the worker stopped');
  });

  test('also removes merged people nothing references any more', async () => {
    const e = await analyzed();
    const [target] = await db.select().from(schema.people).where(eq(schema.people.githubUserId, 1));
    await db.insert(schema.people).values({
      kind: 'unlinked',
      displayName: 'Old Ada',
      unlinkedKey: 'old-ada',
      mergedIntoPersonId: target?.id,
    });
    const c = cli(e);
    expect(await c.run('repo:delete', 'acme/widgets')).toBe(EXIT.ok);
    expect(
      await db.select().from(schema.people).where(eq(schema.people.unlinkedKey, 'old-ada')),
    ).toHaveLength(0);
  });
});

describe('run:full', () => {
  test('queues a full run even though the repository has a live run an automatic request would build on', async () => {
    const e = await analyzed();
    const c = cli(e);

    expect(await c.run('run:full', 'acme/widgets')).toBe(EXIT.ok);

    const [queued] = await db.select().from(schema.runs).where(eq(schema.runs.status, 'queued'));
    expect(queued).toMatchObject({ kind: 'full', baseRunId: null, requestedKey: 'acme/widgets' });
    expect(c.stdout()).toContain(queued?.id);

    // What the web app's request does instead.
    await db.delete(schema.runs).where(eq(schema.runs.id, queued?.id ?? ''));
    const auto = await requestAnalysis(db, {
      ...ACME_REPO,
      now: new Date(FIXED_NOW.getTime() + 1000),
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    expect(auto.runKind).toBe('incremental');
  });

  test('a full run really rescans everything', async () => {
    const e = await analyzed();
    const c = cli(e);
    expect(await c.run('run:full', 'acme/widgets')).toBe(EXIT.ok);
    const [queued] = await db.select().from(schema.runs).where(eq(schema.runs.status, 'queued'));
    const { claimQueuedRuns } = await import('@shiplog/db/write');
    await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
    const { driveRun } = await import('./helpers/drive');
    const result = await driveRun(e.deps, queued?.id ?? '');
    expect(result.terminalError).toBeNull();
    const run = await getRunRecord(db, queued?.id ?? '');
    expect(run).toMatchObject({ kind: 'full', fromSha: null });
    // Every commit was stamped by this run.
    const stamped = await db
      .select()
      .from(schema.commits)
      .where(eq(schema.commits.ingestedRunId, queued?.id ?? ''));
    expect(stamped.length).toBeGreaterThan(0);
  });

  test('a repository that already has an active run is exit 4', async () => {
    const e = await analyzed();
    const c = cli(e);
    expect(await c.run('run:full', 'acme/widgets')).toBe(EXIT.ok);
    expect(await c.run('run:full', 'acme/widgets')).toBe(EXIT.conflict);
    expect(c.stderr()).toContain('already has an active run');
  });

  test('capacity is respected', async () => {
    const e = await analyzed({ MAX_ACTIVE_RUNS: '1' });
    await requestAnalysis(db, {
      owner: 'busy',
      name: 'repo',
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    const c = cli(e);
    expect(await c.run('run:full', 'acme/widgets')).toBe(EXIT.failure);
    expect(c.stderr()).toContain('limit 1');
  });

  test('a repository nobody has analyzed gets a full run too', async () => {
    const e = await analyzed();
    const c = cli(e);
    expect(await c.run('run:full', 'brand/new')).toBe(EXIT.ok);
    const rows = await db
      .select()
      .from(schema.runs)
      .where(eq(schema.runs.requestedKey, 'brand/new'));
    expect(rows[0]).toMatchObject({ kind: 'full', status: 'queued' });
  });
});

describe('run:status', () => {
  test('prints the state of a finished run and of a queued one', async () => {
    const e = await analyzed();
    const [done] = await db.select().from(schema.runs);
    const c = cli(e);
    expect(await c.run('run:status', done?.id ?? '')).toBe(EXIT.ok);
    const text = c.stdout();
    expect(text).toContain(`Run ${done?.id}`);
    expect(text).toContain('acme/widgets');
    expect(text).toContain('Kind:       full');
    expect(text).toMatch(/Status:\s+(ready|partial)/);
    expect(text).toContain('scanning_history done');

    const queued = await requestAnalysis(db, {
      ...ACME_REPO,
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    const c2 = cli(e);
    expect(await c2.run('run:status', queued.runId.toUpperCase())).toBe(EXIT.ok);
    expect(c2.stdout()).toContain('Kind:       incremental');
    expect(c2.stdout()).toContain('Status:     queued');
  });

  test('--json is one parseable object', async () => {
    const e = await analyzed();
    const [done] = await db.select().from(schema.runs);
    const c = cli(e);
    expect(await c.run('run:status', done?.id ?? '', '--json')).toBe(EXIT.ok);
    const parsed = JSON.parse(c.stdout()) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      id: done?.id,
      repository: 'acme/widgets',
      kind: 'full',
      errorCode: null,
    });
    expect(Array.isArray(parsed.stages)).toBe(true);
  });

  test('shows why a failed run failed', async () => {
    const e = await analyzed();
    const [run] = await db
      .insert(schema.runs)
      .values({
        requestedOwner: 'acme',
        requestedName: 'widgets',
        requestedKey: 'acme/widgets',
        kind: 'full',
        status: 'failed',
        errorCode: 'REPO_TOO_LARGE',
        errorMessage: 'This repository is too large to analyze.',
        finishedAt: FIXED_NOW,
      })
      .returning();
    const c = cli(e);
    expect(await c.run('run:status', run?.id ?? '')).toBe(EXIT.ok);
    expect(c.stdout()).toContain('Error:      REPO_TOO_LARGE: This repository is too large');
  });

  test('an unknown run is exit 3', async () => {
    const e = await analyzed();
    const c = cli(e);
    expect(await c.run('run:status', '018f0000-0000-7000-8000-000000000000')).toBe(EXIT.notFound);
    expect(c.stderr()).toContain('No run 018f0000');
  });
});

describe('the program', () => {
  const worker = fileURLToPath(new URL('..', import.meta.url));
  const tsx = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));

  async function program(args: string[], envVars: Record<string, string | undefined>) {
    try {
      const { stdout, stderr } = await execFileAsync(tsx, ['src/cli.ts', ...args], {
        cwd: worker,
        env: { PATH: process.env.PATH, ...envVars },
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failure = error as { code: number; stdout: string; stderr: string };
      return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
    }
  }

  const goodEnv = () => ({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    REDIS_URL: 'redis://localhost:6379',
    GITHUB_TOKEN: 'ghp_cliTestToken0123456789',
    EMAIL_HMAC_KEY: 'worker-test-hmac-key-worker-test-hmac',
  });

  test('reads the same configuration as the worker and reports a run, with exit codes', async () => {
    await analyzed();
    const [run] = await db.select().from(schema.runs);

    const found = await program(['--', 'run:status', run?.id ?? '', '--json'], goodEnv());
    expect(found.code).toBe(0);
    expect(JSON.parse(found.stdout)).toMatchObject({ id: run?.id, repository: 'acme/widgets' });

    const missing = await program(
      ['run:status', '018f0000-0000-7000-8000-000000000000'],
      goodEnv(),
    );
    expect(missing.code).toBe(EXIT.notFound);

    const usage = await program(['run:status'], goodEnv());
    expect(usage.code).toBe(EXIT.usage);
    expect(usage.stderr).toContain('Usage: cli <command>');
  }, 60_000);

  test('help works without any configuration; a missing one is a clear failure', async () => {
    const help = await program(['--help'], {});
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('repo:delete <owner/name>');

    const broken = await program(['run:status', '018f0000-0000-7000-8000-000000000000'], {});
    expect(broken.code).toBe(EXIT.failure);
    expect(broken.stderr).toContain('DATABASE_URL');
  }, 60_000);
});
