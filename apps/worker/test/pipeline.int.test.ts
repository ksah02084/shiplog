import { AppError, type Clock } from '@shiplog/core';
import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import { listRecentRepos, searchCommandMenu } from '@shiplog/db/read';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRunRecord } from '@shiplog/db/worker';
import { claimQueuedRuns } from '@shiplog/db/write';
import type { FixtureRepo } from '@shiplog/git/testing';
import { createFakeGithubApi, type FakeGithubData } from '@shiplog/github/testing';
import { and, count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { WorkerDeps } from '../src/deps';
import { STAGE_FNS } from '../src/pipeline/stages';
import type { StageContext, StageName } from '../src/pipeline/types';
import { ACME_REPO, acmeGithubData, buildAcme, USERS } from './helpers/acme';
import { checksumTables } from './helpers/checksum';
import { type DriveResult, driveRun } from './helpers/drive';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { wrapGithub } from './helpers/faults';

let db: Db;
let repo: FixtureRepo;
let env: TestEnv | null = null;
/** Table digest of one clean run of the scenario; the baseline for convergence tests. */
let cleanChecksum: Record<string, string> | null = null;

beforeAll(async () => {
  db = await setupTestDb();
  repo = await buildAcme();
});
afterAll(async () => {
  await repo.dispose();
  await closeDb(db);
});

/** Each test starts from empty tables and closes the environment it created. */
function useFreshState(): void {
  beforeEach(() => resetDb(db));
  afterEach(async () => {
    await env?.close();
    env = null;
  });
}

async function setup(
  over: {
    data?: FakeGithubData;
    config?: Record<string, string>;
    wrap?: Parameters<typeof wrapGithub>[1];
    fixture?: FixtureRepo | null;
    clock?: Clock;
  } = {},
): Promise<WorkerDeps> {
  const github = wrapGithub(
    createFakeGithubApi(over.data ?? acmeGithubData(repo)),
    over.wrap ?? {},
  );
  env = await createTestEnv({ db, github, config: over.config, clock: over.clock });
  if (over.fixture !== null) await env.serve(over.fixture ?? repo);
  return env.deps;
}

/** What the dispatcher does for a request: insert a queued run and claim it. */
async function startRun(name = 'Widgets', owner = 'Acme', at = FIXED_NOW): Promise<string> {
  const { runId } = await requestAnalysis(db, {
    owner,
    name,
    now: at,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  await claimQueuedRuns(db, { limit: 10, now: at });
  return runId;
}

describe('full run', () => {
  // One pipeline run; the tests below read the facts it left behind.
  let runId: string;
  let result: DriveResult;

  beforeAll(async () => {
    await resetDb(db);
    const deps = await setup();
    runId = await startRun();
    result = await driveRun(deps, runId);
    cleanChecksum = await checksumTables(db);
  });
  afterAll(async () => {
    await env?.close();
    env = null;
  });

  test('ends ready, stores facts, and flips current_run_id', async () => {
    expect(result.terminalError).toBeNull();
    expect(result.completed).toEqual([
      'cloning',
      'scanning_history',
      'resolving_identities',
      'fetching_github',
      'aggregating',
      'analyzing_ownership',
      'summarizing',
    ]);
    const run = await getRunRecord(db, runId);
    const headSha = repo.sha('revert');
    expect(run).toMatchObject({ status: 'ready', stage: null, headSha });
    // Summaries are off without a provider: recorded, but not a degradation.
    expect(run?.warnings.map((w) => w.code)).toEqual(['summaries_disabled']);
    expect(run?.githubSyncedAt).toEqual(FIXED_NOW);
    // jsonb does not keep key order.
    expect(
      Object.fromEntries(Object.entries(run?.stages ?? {}).map(([k, v]) => [k, v.status])),
    ).toEqual({
      cloning: 'done',
      scanning_history: 'done',
      resolving_identities: 'done',
      fetching_github: 'done',
      aggregating: 'done',
      analyzing_ownership: 'done',
      summarizing: 'skipped',
    });
    const [repoRow] = await db.select().from(schema.repos);
    expect(repoRow).toMatchObject({
      id: ACME_REPO.id,
      currentRunId: runId,
      lastAnalyzedSha: headSha,
      owner: 'acme',
      classifierVersion: 1,
      sweepVersion: 1,
    });
    expect(repoRow?.prsCursor).not.toBeNull();
    const events = await db
      .select()
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    expect(events.map((e) => e.code)).toContain('run_completed');
  });

  test('commits: every non-merge commit, first-parent flags, classes, authors, reverts', async () => {
    const commits = await db.select().from(schema.commits);
    // base, f1, f2, m1, squash, dan1, dep, bad, revert (the merge commit is excluded)
    expect(commits.map((c) => c.sha).sort()).toEqual(
      ['base', 'f1', 'f2', 'm1', 'squash', 'dan1', 'dep', 'bad', 'revert']
        .map((id) => repo.sha(id))
        .sort(),
    );
    const bySha = new Map(commits.map((c) => [c.sha, c]));
    const commit = (id: string) => bySha.get(repo.sha(id));
    expect(commit('f1')?.isFirstParent).toBe(false);
    expect(commit('m1')?.isFirstParent).toBe(true);
    expect(commit('revert')?.revertsSha).toBe(repo.sha('bad'));
    expect(commit('bad')?.revertsSha).toBeNull();
    expect(commit('base')).toMatchObject({ convType: 'chore', isSweep: false, filesChanged: 7 });
    expect(commit('squash')?.subject).toBe('feat: add other (#2)');

    const changes = await db
      .select()
      .from(schema.fileChanges)
      .where(eq(schema.fileChanges.sha, repo.sha('base')));
    expect(Object.fromEntries(changes.map((c) => [c.path, c.fileClass]))).toEqual({
      'README.md': 'docs',
      'package.json': 'config',
      'src/a.ts': 'source',
      'test/a.test.ts': 'test',
      'dist/bundle.js': 'generated',
      // Not by path: its HEAD blob starts with a generated marker.
      'src/api.ts': 'generated',
      '.mailmap': 'config',
    });

    const authors = await db
      .select()
      .from(schema.commitAuthors)
      .where(eq(schema.commitAuthors.sha, repo.sha('squash')));
    expect(authors.map((a) => [a.role, a.name]).sort()).toEqual([
      ['author', 'Ada Old'],
      ['coauthor', 'Cat Coder'],
    ]);
    // Blob facts are cached for the files that needed content to be classified.
    expect(await db.$count(schema.blobStats)).toBeGreaterThan(0);
  });

  test('identities: aliases map to people through the mailmap, noreply and API rules', async () => {
    const aliases = await db
      .select({ alias: schema.personAliases, person: schema.people })
      .from(schema.personAliases)
      .innerJoin(schema.people, eq(schema.people.id, schema.personAliases.personId));
    const byName = (name: string) => aliases.filter((a) => a.alias.displayName === name);

    // ada@example.com and ada.old@example.com are one identity group (mailmap) and one account.
    const ada = aliases.filter((a) => a.person.githubUserId === USERS.ada.id);
    expect(ada).toHaveLength(2);
    expect(ada[0]?.person).toMatchObject({
      kind: 'user',
      login: 'ada',
      displayName: 'Ada Lovelace',
    });
    expect(byName('dan')[0]).toMatchObject({
      alias: { source: 'noreply' },
      person: { githubUserId: 12345, login: 'dan', kind: 'user' },
    });
    expect(byName('Bob Builder')[0]?.person.githubUserId).toBe(USERS.bob.id);
    // Cat only appears as a co-author trailer, so no lookup identifies the account.
    expect(byName('Cat Coder')[0]?.person).toMatchObject({ kind: 'unlinked', githubUserId: null });
    const dependabot = aliases.find((a) => a.alias.displayName === 'dependabot[bot]');
    expect(dependabot?.person.kind).toBe('bot');
    expect(await db.$count(schema.emailResolutions)).toBeGreaterThan(0);
  });

  test('no raw email is written to commit, alias or people tables', async () => {
    const tables = ['commits', 'commit_authors', 'person_aliases', 'people', 'email_resolutions'];
    for (const table of tables) {
      const found = await db.execute(
        sql`select 1 from ${sql.identifier(table)} t where t::text ~ '@[a-z0-9-]+\\.[a-z]'`,
      );
      expect(found, `raw email in ${table}`).toHaveLength(0);
    }
  });

  test('GitHub facts: PRs, reviews, issues, details, linkage and refreshed profiles', async () => {
    const people = await db.select().from(schema.people);
    const personId = (githubId: number) => people.find((p) => p.githubUserId === githubId)?.id;

    const prs = await db.select().from(schema.pullRequests).orderBy(schema.pullRequests.number);
    expect(prs.map((p) => [p.number, p.state, p.authorPersonId])).toEqual([
      [1, 'merged', personId(USERS.bob.id)],
      [2, 'merged', personId(USERS.cat.id)],
      [3, 'open', personId(USERS.dan.id)],
      [4, 'closed', null],
    ]);
    expect(prs[0]).toMatchObject({
      mergedByPersonId: personId(USERS.ada.id),
      labels: ['feature'],
      mergeCommitSha: repo.sha('merge'),
      firstResponderPersonId: personId(USERS.ada.id),
      convType: 'feat',
    });
    expect(prs[0]?.detailsFetchedAt).toEqual(FIXED_NOW);
    expect(prs[2]?.detailsFetchedAt).toBeNull();

    // The pending review is not stored.
    const reviews = await db.select().from(schema.prReviews).orderBy(schema.prReviews.ghId);
    expect(reviews.map((r) => [r.ghId, r.state, r.isSubstantive, r.reviewerPersonId])).toEqual([
      [501, 'approved', false, personId(USERS.ada.id)],
      [502, 'changes_requested', true, personId(USERS.cat.id)],
      [503, 'commented', false, personId(USERS.actions.id)],
    ]);

    expect(await db.$count(schema.prFiles)).toBe(2);
    const prCommits = await db.select().from(schema.prCommits);
    expect(prCommits.map((c) => c.prNumber).sort()).toEqual([1, 1, 2]);
    expect(await db.select().from(schema.prIssueLinks)).toEqual([
      { repoId: ACME_REPO.id, prNumber: 1, issueNumber: 7 },
    ]);
    const [issue] = await db.select().from(schema.issues);
    expect(issue).toMatchObject({
      number: 7,
      state: 'closed',
      stateReason: 'completed',
      authorPersonId: personId(USERS.grace.id),
    });

    // Actors seen only on PRs, reviews and issues get their profile refreshed by GitHub id.
    expect(people.find((p) => p.githubUserId === USERS.grace.id)).toMatchObject({
      login: 'grace',
      displayName: 'Grace Hopper',
      avatarUrl: 'https://avatars.example/9',
      kind: 'user',
    });
    expect(people.find((p) => p.githubUserId === USERS.actions.id)?.kind).toBe('bot');

    // Squash and rebase landing, PR commits, and the open PR's suffix is not enough.
    const linked = await db
      .select({ sha: schema.commits.sha, pr: schema.commits.prNumber })
      .from(schema.commits);
    const prOf = (id: string) => linked.find((c) => c.sha === repo.sha(id))?.pr ?? null;
    expect(prOf('squash')).toBe(2);
    expect(prOf('f1')).toBe(1);
    expect(prOf('f2')).toBe(1);
    expect(prOf('dan1')).toBeNull();
    expect(prOf('base')).toBeNull();
    expect(linked.filter((c) => c.pr !== null)).toHaveLength(3);
  });
});

describe('idempotency', () => {
  useFreshState();
  test('executing any stage twice leaves the tables unchanged', async () => {
    const deps = await setup();
    const runId = await startRun();
    // Run the first stages for real so each stage has its inputs.
    await driveRun(deps, runId, { until: 'cloning' });
    const stages: StageName[] = [
      'cloning',
      'scanning_history',
      'resolving_identities',
      'fetching_github',
    ];
    for (const stage of stages) {
      const execute = async () => {
        const run = await getRunRecord(db, runId);
        if (!run) throw new Error('run missing');
        const repoRow = run.repoId === null ? null : await getRepo(run.repoId);
        const ctx: StageContext = {
          run,
          repo: repoRow,
          deps,
          log: deps.logger,
          progress: async () => undefined,
          signal: new AbortController().signal,
          attempt: 1,
          maxAttempts: 5,
        };
        await STAGE_FNS[stage](ctx);
      };
      await execute();
      const once = await checksumTables(db);
      await execute();
      expect(await checksumTables(db), `stage ${stage}`).toEqual(once);
    }
  });
});

async function getRepo(id: number) {
  const [row] = await db.select().from(schema.repos).where(eq(schema.repos.id, id));
  return row ?? null;
}

describe('failures and retries', () => {
  useFreshState();
  test('a transient failure in the middle of a stage retries and converges to the same tables', async () => {
    const expected = cleanChecksum;
    expect(expected, 'the full-run baseline').not.toBeNull();

    // Fails once after the PRs were written, before any PR details were fetched.
    let failed = false;
    const deps = await setup({
      wrap: {
        before: (call) => {
          if (call.operation === 'PrDetails' && !failed) {
            failed = true;
            throw new AppError('GITHUB_UNAVAILABLE', 'injected outage');
          }
        },
      },
    });
    const runId = await startRun();
    const result = await driveRun(deps, runId);

    expect(failed).toBe(true);
    expect(result.terminalError).toBeNull();
    const run = await getRunRecord(db, runId);
    expect(run?.status).toBe('ready');
    expect(run?.stages.fetching_github?.attempts).toBe(2);
    expect(await checksumTables(db)).toEqual(expected);
    const events = await db
      .select()
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    expect(events.filter((e) => e.code === 'stage_retry')).toHaveLength(1);
  });

  test('a non-retryable error fails the run with a safe message and keeps the previous live run', async () => {
    const first = await setup();
    const previous = await startRun();
    await driveRun(first, previous);
    await env?.close();

    const deps = await setup({
      fixture: null,
      wrap: {
        before: (call) => {
          if (call.operation === 'PullRequestsPage') {
            throw new AppError('GITHUB_AUTH', 'bad credentials for ghp_secretTokenValue');
          }
        },
      },
    });
    await env?.serve(repo);
    const runId = await startRun();
    const result = await driveRun(deps, runId);

    expect(result.terminalError?.code).toBe('GITHUB_AUTH');
    const run = await getRunRecord(db, runId);
    expect(run).toMatchObject({ status: 'failed', errorCode: 'GITHUB_AUTH' });
    expect(run?.errorMessage).toBe(
      'The GitHub credentials were rejected. Please contact the operator.',
    );
    expect(JSON.stringify(run)).not.toContain('ghp_secretTokenValue');
    expect(run?.stages.fetching_github?.status).toBe('failed');
    const [repoRow] = await db.select().from(schema.repos);
    expect(repoRow?.currentRunId).toBe(previous);
  });

  test('a transient database error (deadlock) is retried and the run reaches ready', async () => {
    const deps = await setup();
    const runId = await startRun();
    let calls = 0;
    const result = await driveRun(deps, runId, {
      stages: {
        scanning_history: async (ctx) => {
          calls += 1;
          if (calls === 1) {
            // What postgres.js throws for a deadlock, wrapped the way drizzle wraps it.
            const driver = Object.assign(new Error('deadlock detected'), { code: '40P01' });
            throw new Error('Failed query: insert into commits', { cause: driver });
          }
          return STAGE_FNS.scanning_history(ctx);
        },
      },
    });
    expect(calls).toBe(2);
    expect(result.terminalError).toBeNull();
    const run = await getRunRecord(db, runId);
    expect(run?.status).toBe('ready');
    expect(run?.stages.scanning_history?.attempts).toBe(2);
    const events = await db
      .select()
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    expect(events.find((e) => e.code === 'stage_retry')?.data).toMatchObject({ code: 'INTERNAL' });
  });

  test('a database error that is not transient fails the run without retries', async () => {
    const deps = await setup();
    const runId = await startRun();
    let calls = 0;
    const result = await driveRun(deps, runId, {
      stages: {
        scanning_history: async () => {
          calls += 1;
          throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
        },
      },
    });
    expect(calls).toBe(1);
    expect(result.terminalError?.code).toBe('INTERNAL');
    expect(await getRunRecord(db, runId)).toMatchObject({
      status: 'failed',
      errorCode: 'INTERNAL',
      errorMessage: 'Something went wrong on our side. Please try again later.',
    });
  });

  test('CLONE_TIMEOUT is retried once: a second timeout fails the run', async () => {
    const deps = await setup();
    const runId = await startRun();
    let calls = 0;
    const result = await driveRun(deps, runId, {
      stages: {
        cloning: async () => {
          calls += 1;
          throw new AppError('CLONE_TIMEOUT', 'clone took too long');
        },
      },
    });
    expect(calls).toBe(2);
    expect(result.terminalError?.code).toBe('CLONE_TIMEOUT');
    expect(await getRunRecord(db, runId)).toMatchObject({
      status: 'failed',
      errorCode: 'CLONE_TIMEOUT',
      errorMessage: 'Downloading the repository took too long.',
    });
  });

  test('a single CLONE_TIMEOUT is survived by the retry', async () => {
    const deps = await setup();
    const runId = await startRun();
    let calls = 0;
    const result = await driveRun(deps, runId, {
      stages: {
        cloning: async (ctx) => {
          calls += 1;
          if (calls === 1) throw new AppError('CLONE_TIMEOUT', 'clone took too long');
          return STAGE_FNS.cloning(ctx);
        },
      },
    });
    expect(result.terminalError).toBeNull();
    expect((await getRunRecord(db, runId))?.status).toBe('ready');
  });

  test('retries stop after five attempts and fail the run', async () => {
    const deps = await setup({
      wrap: {
        before: (call) => {
          if (call.operation === 'GET /repos/{owner}/{repo}') {
            throw new AppError('GITHUB_UNAVAILABLE', 'down');
          }
        },
      },
    });
    const runId = await startRun();
    const result = await driveRun(deps, runId);
    expect(result.terminalError?.code).toBe('GITHUB_UNAVAILABLE');
    expect(await getRunRecord(db, runId)).toMatchObject({
      status: 'failed',
      errorCode: 'GITHUB_UNAVAILABLE',
    });
  });

  test('GITHUB_RATE_LIMITED delays the stage until retryAt without consuming attempts', async () => {
    let limited = false;
    const retryAt = new Date(Date.now() + 90_000);
    const deps = await setup({
      wrap: {
        before: (call) => {
          if (call.operation === 'PullRequestsPage' && !limited) {
            limited = true;
            throw new AppError('GITHUB_RATE_LIMITED', 'budget low', { retryAt });
          }
        },
      },
    });
    const runId = await startRun();
    const result = await driveRun(deps, runId);

    expect(result.delays).toEqual([retryAt]);
    expect(result.terminalError).toBeNull();
    const run = await getRunRecord(db, runId);
    expect(run).toMatchObject({ status: 'ready', waitingUntil: null });
    const events = await db
      .select()
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    const waiting = events.find((e) => e.code === 'github_rate_limited');
    expect(waiting?.data).toEqual({ until: retryAt.toISOString() });
    expect(waiting?.message).toBe(
      'GitHub is rate limiting us. The analysis will continue automatically.',
    );
  });

  test('a shutdown mid-stage leaves the stage running and asks for a short delay', async () => {
    const abort = new AbortController();
    const deps = await setup({
      wrap: {
        before: (call) => {
          if (call.operation === 'PullRequestsPage') {
            abort.abort();
            throw new AppError('ABORTED', 'github request aborted');
          }
        },
      },
    });
    const runId = await startRun();
    const result = await driveRun(deps, runId, { signal: abort.signal });
    expect(result.delays).toHaveLength(1);
    expect(result.completed).toEqual(['cloning', 'scanning_history', 'resolving_identities']);
  });
});

describe('policies and guardrails', () => {
  useFreshState();
  const failsWith = async (code: string, setupOver: Parameters<typeof setup>[0]): Promise<void> => {
    const deps = await setup(setupOver);
    const runId = await startRun();
    const result = await driveRun(deps, runId);
    expect(result.terminalError?.code).toBe(code);
    expect(result.completed).toEqual([]);
    expect(await getRunRecord(db, runId)).toMatchObject({ status: 'failed', errorCode: code });
    // A refused repository is not stored as a base fact.
    expect(await db.$count(schema.commits)).toBe(0);
  };

  test('private repository with ALLOW_PRIVATE_REPOS=false', async () => {
    await failsWith('REPO_PRIVATE_NOT_ALLOWED', {
      data: { ...acmeGithubData(repo), repo: { ...ACME_REPO, isPrivate: true } },
    });
  });

  test('private repository is analyzed when allowed', async () => {
    const deps = await setup({
      data: { ...acmeGithubData(repo), repo: { ...ACME_REPO, isPrivate: true } },
      config: { ALLOW_PRIVATE_REPOS: 'true' },
    });
    const runId = await startRun();
    await driveRun(deps, runId);
    expect(await getRunRecord(db, runId)).toMatchObject({ status: 'ready' });
    const [row] = await db.select().from(schema.repos);
    expect(row?.isPrivate).toBe(true);
  });

  /** A repository analyzed while public, then refused: the next run's failure must hide what is stored. */
  async function analyzePublicThenRefuse(refusing: FakeGithubData, code: string): Promise<void> {
    const first = await startRun();
    await driveRun(await setup(), first);
    const open = await listRecentRepos(db, 10);
    expect(open.map((r) => r.name)).toEqual(['widgets']);
    const found = async () => {
      const result = await searchCommandMenu(db, { scope: null, q: 'widgets' });
      return result?.scope === 'global' ? result.repos.map((r) => r.name) : [];
    };
    expect(await found()).toEqual(['widgets']);
    const [before] = await db.select().from(schema.repos);
    expect(before).toMatchObject({ isPrivate: false });

    await env?.close();
    env = null;
    const second = await startRun();
    const result = await driveRun(await setup({ data: refusing }), second);
    expect(result.terminalError?.code).toBe(code);

    // Hidden, not deleted: the live run and every fact stay; every public read stops showing it.
    const [after] = await db.select().from(schema.repos);
    expect(after).toMatchObject({ isPrivate: true, currentRunId: before?.currentRunId });
    expect(await db.$count(schema.commits)).toBeGreaterThan(0);
    expect(await listRecentRepos(db, 10)).toEqual([]);
    expect(await found()).toEqual([]);
  }

  test('a public repository that turns private is hidden before the run is refused', async () => {
    await analyzePublicThenRefuse(
      { ...acmeGithubData(repo), repo: { ...ACME_REPO, isPrivate: true } },
      'REPO_PRIVATE_NOT_ALLOWED',
    );
  });

  test('a known repository that GitHub no longer finds is hidden, with its data kept', async () => {
    await analyzePublicThenRefuse(
      { ...acmeGithubData(repo), repo: { ...ACME_REPO, id: 9999, name: 'renamed-elsewhere' } },
      'REPO_NOT_FOUND',
    );
  });

  test('oversized repository', async () => {
    await failsWith('REPO_TOO_LARGE', {
      data: { ...acmeGithubData(repo), repo: { ...ACME_REPO, sizeKb: 2 * 1024 + 1 } },
      config: { MAX_REPO_SIZE_MB: '2' },
    });
  });

  test('unknown repository', async () => {
    const deps = await setup();
    const { runId } = await requestAnalysis(db, {
      owner: 'acme',
      name: 'nope',
      now: FIXED_NOW,
      cooldownMinutes: 0,
      maxActiveRuns: 20,
    });
    await claimQueuedRuns(db, { limit: 10, now: FIXED_NOW });
    const result = await driveRun(deps, runId);
    expect(result.terminalError?.code).toBe('REPO_NOT_FOUND');
  });

  test('empty repository', async () => {
    const empty = await (await import('@shiplog/git/testing')).createFixtureRepo([]);
    try {
      await failsWith('REPO_EMPTY', { fixture: empty });
    } finally {
      await empty.dispose();
    }
  });

  test('MAX_COMMITS keeps the newest commits and the run is partial', async () => {
    const deps = await setup({ config: { MAX_COMMITS: '3' } });
    const runId = await startRun();
    await driveRun(deps, runId);

    const run = await getRunRecord(db, runId);
    expect(run?.status).toBe('partial');
    expect(run?.warnings.map((w) => w.code)).toEqual(['history_truncated', 'summaries_disabled']);
    expect(run?.warnings[0]?.data).toEqual({ scanned: 3, total: 9 });
    expect(run?.stages.scanning_history?.status).toBe('degraded');
    const commits = await db.select({ sha: schema.commits.sha }).from(schema.commits);
    expect(commits.map((c) => c.sha).sort()).toEqual(
      ['revert', 'bad', 'dep'].map((id) => repo.sha(id)).sort(),
    );
    const [repoRow] = await db.select().from(schema.repos);
    expect(repoRow?.currentRunId).toBe(runId);
  });

  test('MAX_PRS keeps the most recently updated PRs and still stores the cursor', async () => {
    const deps = await setup({ config: { MAX_PRS: '2' } });
    const runId = await startRun();
    await driveRun(deps, runId);

    const run = await getRunRecord(db, runId);
    expect(run?.status).toBe('partial');
    expect(run?.warnings.map((w) => w.code)).toEqual(['prs_truncated', 'summaries_disabled']);
    const prs = await db.select({ n: schema.pullRequests.number }).from(schema.pullRequests);
    expect(prs.map((p) => p.n).sort()).toEqual([2, 3]);
    const [repoRow] = await db.select().from(schema.repos);
    expect(repoRow?.prsCursor).not.toBeNull();
  });

  test('unusable issue data degrades the run instead of failing it', async () => {
    const deps = await setup({
      wrap: {
        before: (call) => {
          if (call.operation === 'Issues')
            throw new AppError('GITHUB_BAD_RESPONSE', 'schema mismatch');
        },
      },
    });
    const runId = await startRun();
    await driveRun(deps, runId);
    const run = await getRunRecord(db, runId);
    expect(run?.status).toBe('partial');
    expect(run?.warnings.map((w) => w.code)).toEqual(['issues_unavailable', 'summaries_disabled']);
    expect(await db.$count(schema.issues)).toBe(0);
    expect(await db.$count(schema.pullRequests)).toBe(4);
  });
});

describe('duplicate and repeat runs', () => {
  useFreshState();
  test('a request under an old name of an active repository ends superseded', async () => {
    const deps = await setup({ wrap: { renameRepo: { from: 'old-name', to: 'widgets' } } });
    const first = await startRun('Widgets');
    await driveRun(deps, first, { until: 'cloning' });
    expect(await getRunRecord(db, first)).toMatchObject({
      status: 'running',
      repoId: ACME_REPO.id,
    });

    const second = await startRun('old-name');
    const result = await driveRun(deps, second);
    expect(result.terminalError).toBeNull();
    const superseded = await getRunRecord(db, second);
    expect(superseded).toMatchObject({
      status: 'superseded',
      duplicateOfRunId: first,
      repoId: ACME_REPO.id,
    });
    expect(superseded?.stages.cloning?.status).toBe('skipped');
    // The surviving run continues normally.
    await driveRun(deps, first, { from: 'scanning_history' });
    expect(await getRunRecord(db, first)).toMatchObject({ status: 'ready' });
    const names = await db.select({ n: schema.repoNames.nameLower }).from(schema.repoNames);
    expect(names.map((n) => n.n).sort()).toEqual(['old-name', 'widgets']);
  });

  test('a second run after a force-push rescans history and warns', async () => {
    const forced = await (await import('@shiplog/git/testing')).createFixtureRepo([
      { op: 'commit', id: 'base', message: 'base', files: { 'a.txt': 'a\n' } },
      { op: 'commit', id: 'old', message: 'to be dropped', files: { 'b.txt': 'b\n' } },
    ]);
    try {
      const deps = await setup({ fixture: forced });
      const first = await startRun();
      await driveRun(deps, first);
      expect(await db.$count(schema.commits)).toBe(2);

      await forced.apply([
        { op: 'forcePush', to: 'base' },
        { op: 'commit', id: 'new', message: 'replacement', files: { 'c.txt': 'c\n' } },
      ]);
      await env?.serve(forced);
      const second = await startRun();
      await driveRun(deps, second);

      const run = await getRunRecord(db, second);
      expect(run?.status).toBe('partial');
      // The fake GitHub does not know these commits, so their authors stay unchecked too.
      expect(run?.warnings.map((w) => w.code)).toEqual([
        'history_rewritten',
        'identities_partially_resolved',
        'summaries_disabled',
      ]);
      const commits = await db.select({ sha: schema.commits.sha }).from(schema.commits);
      expect(commits.map((c) => c.sha).sort()).toEqual(
        [forced.sha('base'), forced.sha('new')].sort(),
      );
      expect(await db.$count(schema.fileChanges)).toBe(2);
      const [row] = await db.select().from(schema.repos);
      expect(row?.currentRunId).toBe(second);
      expect(row?.lastAnalyzedSha).toBe(forced.sha('new'));
    } finally {
      await forced.dispose();
    }
  });

  test('retention keeps the newest RUN_RETENTION completed runs and the live one', async () => {
    let now = FIXED_NOW;
    const deps = await setup({ config: { RUN_RETENTION: '2' }, clock: { now: () => now } });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      // Each run finishes a minute after the previous one.
      now = new Date(FIXED_NOW.getTime() + i * 60_000);
      const id = await startRun('Widgets', 'Acme', now);
      await driveRun(deps, id);
      ids.push(id);
    }
    // The third completion already pruned the first.
    const left = await db.select({ id: schema.runs.id }).from(schema.runs);
    expect(left.map((r) => r.id).sort()).toEqual([ids[1], ids[2]].sort());
    const [row] = await db.select().from(schema.repos);
    expect(row?.currentRunId).toBe(ids[2]);
    // Commits are base facts, not per-run rows, so retention leaves them alone.
    expect(await db.$count(schema.commits)).toBe(9);
    expect(
      await db
        .select({ n: count() })
        .from(schema.runEvents)
        .where(and(eq(schema.runEvents.runId, ids[0] as string))),
    ).toEqual([{ n: 0 }]);
  });
});
