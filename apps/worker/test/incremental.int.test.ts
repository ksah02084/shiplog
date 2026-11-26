// Integration tests of incremental refresh (ROADMAP Task 16, ARCHITECTURE §6) over real Postgres,
// a real bare clone, and the fake GitHub: what an unchanged refresh costs, that only new commits
// are read, the PR cursor and its overlap, identity lookups for new aliases only, a force-push and
// its blame cache, and the unlinked-to-linked identity upgrade through whole runs. That an
// incremental run equals a full run is the job of equivalence.int.test.ts.

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '@shiplog/core';
import { closeDb, type Db } from '@shiplog/db';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRunRecord } from '@shiplog/db/worker';
import { createFixtureRepo, type FixtureRepo, type FixtureStep } from '@shiplog/git/testing';
import { ADA, BOB, buildScenario, CAT } from '@shiplog/git/testing/scenarios';
import { PR_CURSOR_OVERLAP_MS } from '@shiplog/github';
import {
  createFakeGithubApi,
  type FakeGithubApi,
  type FakeGithubData,
  fakePullRequest,
  fakeUser,
} from '@shiplog/github/testing';
import { createFakeProvider, type FakeProvider } from '@shiplog/llm/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { WorkerDeps } from '../src/deps';
import { STAGE_FNS } from '../src/pipeline/stages';
import type { StageFn } from '../src/pipeline/types';
import { ACME_REPO, acmeGithubData, buildAcme } from './helpers/acme';
import { githubDataFor, SCENARIO_REPO } from './helpers/advances';
import { driveRun } from './helpers/drive';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { differingTables, readSnapshot } from './helpers/equivalence';
import { wrapGithub } from './helpers/faults';
import {
  analyze,
  type GitSpy,
  type MutableClock,
  mutableClock,
  spyOnGit,
  startRun,
  switchableGithub,
} from './helpers/incremental';
import { readRunTablesForGolden } from './helpers/run-tables';

let db: Db;
let env: TestEnv | null = null;
const repos: FixtureRepo[] = [];

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});
afterEach(async () => {
  await env?.close();
  env = null;
  await Promise.all(repos.splice(0).map((repo) => repo.dispose()));
});

const DAY_MS = 86_400_000;

interface Setup {
  repo: FixtureRepo;
  deps: WorkerDeps;
  spy: GitSpy;
  clock: MutableClock;
  /** What the fake served until now; `github.use` swaps it. */
  fake: FakeGithubApi;
  github: ReturnType<typeof switchableGithub>;
  llm: FakeProvider;
}

/** Acme (PRs, reviews, an issue) analyzed once in full, with a fake summary provider. */
async function acme(): Promise<Setup & { owner: string; name: string }> {
  await resetDb(db);
  const repo = await buildAcme();
  repos.push(repo);
  const fake = createFakeGithubApi(acmeGithubData(repo));
  const github = switchableGithub(fake);
  const llm = createFakeProvider();
  const clock = mutableClock(FIXED_NOW);
  env = await createTestEnv({ db, github, llm, clock });
  const spy = spyOnGit(env.deps.git);
  const deps = { ...env.deps, git: spy };
  await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
  const first = await analyze(deps, ACME_REPO);
  expect(first.kind).toBe('full');
  return { repo, deps, spy, clock, fake, github, llm, ...ACME_REPO };
}

const liveRunOf = async (repoId: number): Promise<string> => {
  const [row] = await db.select().from(schema.repos).where(eq(schema.repos.id, repoId));
  if (!row?.currentRunId) throw new Error('no live run');
  return row.currentRunId;
};

describe('an unchanged repository', () => {
  test('costs no blame, no LLM call, no history walk and at most three GitHub requests', async () => {
    const s = await acme();
    const firstRun = await liveRunOf(ACME_REPO.id);
    // The first run did all of it.
    expect(s.llm.calls.length).toBeGreaterThan(0);
    expect(s.spy.blames.length).toBeGreaterThan(0);
    const llmBefore = s.llm.calls.length;
    const githubBefore = s.fake.calls.length;
    s.spy.reset();
    s.clock.set(new Date(FIXED_NOW.getTime() + DAY_MS));

    const second = await analyze(s.deps, { owner: s.owner, name: s.name });

    expect(second.kind).toBe('incremental');
    expect(s.spy.blames).toEqual([]);
    expect(s.spy.logs).toEqual([]);
    expect(s.llm.calls.length - llmBefore).toBe(0);
    const requests = s.fake.calls.slice(githubBefore);
    // Repository metadata (answered 304 by the conditional request) and one page of pull requests.
    expect(requests.map((call) => call.operation).sort()).toEqual([
      'GET /repos/{owner}/{repo}',
      'PullRequestsPage',
    ]);
    expect(requests.length).toBeLessThanOrEqual(3);

    // The new run is the same analysis.
    const secondRun = await liveRunOf(ACME_REPO.id);
    expect(secondRun).not.toBe(firstRun);
    expect(await readRunTablesForGolden(db, secondRun)).toEqual(
      await readRunTablesForGolden(db, firstRun),
    );
    const run = await getRunRecord(db, secondRun);
    expect(run).toMatchObject({ kind: 'incremental', baseRunId: firstRun });
    expect(run?.stages.scanning_history?.status).toBe('done');
  });

  test('a failed refresh leaves the live run and the cursors alone, and the next one builds on them', async () => {
    const s = await acme();
    const live = await liveRunOf(ACME_REPO.id);
    const [before] = await db.select().from(schema.repos);
    s.clock.set(new Date(FIXED_NOW.getTime() + DAY_MS));

    // GitHub refuses the token while the pull requests are read: not retryable.
    s.github.use(
      wrapGithub(s.fake, {
        before: (call) => {
          if (call.operation === 'PullRequestsPage') throw new AppError('GITHUB_AUTH', 'bad token');
        },
      }),
    );
    const failed = await startRun(db, { ...ACME_REPO, at: s.clock.now() });
    expect(failed.kind).toBe('incremental');
    const result = await driveRun(s.deps, failed.runId);
    expect(result.terminalError?.code).toBe('GITHUB_AUTH');
    expect((await getRunRecord(db, failed.runId))?.status).toBe('failed');

    const [after] = await db.select().from(schema.repos);
    expect(after).toMatchObject({
      currentRunId: live,
      lastAnalyzedSha: before?.lastAnalyzedSha,
      prsCursor: before?.prsCursor,
      classifierVersion: before?.classifierVersion,
    });

    s.github.use(s.fake);
    s.clock.set(new Date(FIXED_NOW.getTime() + 2 * DAY_MS));
    const next = await analyze(s.deps, ACME_REPO);
    expect(next.kind).toBe('incremental');
    expect((await getRunRecord(db, await liveRunOf(ACME_REPO.id)))?.baseRunId).toBe(live);
  });
});

describe('new commits', () => {
  test('only the commits after the last analyzed one are read, and only changed files are blamed', async () => {
    const s = await acme();
    const before = await liveRunOf(ACME_REPO.id);
    const storedBefore = (await db.select().from(schema.commits)).length;
    const oldHead = s.repo.sha('revert');
    await s.repo.apply([
      {
        op: 'commit',
        id: 'n1',
        message: 'feat: touch a and add new',
        author: BOB,
        files: { 'src/a.ts': 'a1\nA2\na3\na4\na5\nmore\n', 'src/new.ts': 'new 1\nnew 2\n' },
      },
      { op: 'branch', name: 'side' },
      {
        op: 'commit',
        id: 'n2',
        message: 'docs: side note',
        author: CAT,
        files: { 'SIDE.md': 'side\n' },
      },
      { op: 'checkout', name: 'main' },
      { op: 'merge', id: 'nm', branch: 'side', message: 'Merge side', author: ADA },
    ]);
    await env?.serve(s.repo, ACME_REPO.owner, ACME_REPO.name);
    s.spy.reset();
    s.clock.set(new Date(FIXED_NOW.getTime() + DAY_MS));

    await analyze(s.deps, { owner: s.owner, name: s.name });

    const newHead = s.repo.sha('nm');
    expect(s.spy.logs).toEqual([{ range: `${oldHead}..${newHead}` }]);
    const run = await getRunRecord(db, await liveRunOf(ACME_REPO.id));
    expect(run).toMatchObject({ kind: 'incremental', baseRunId: before, fromSha: oldHead });
    const scanned = await db
      .select({ sha: schema.commits.sha })
      .from(schema.commits)
      .where(eq(schema.commits.ingestedRunId, run?.id ?? ''));
    expect(scanned.map((c) => c.sha).sort()).toEqual([s.repo.sha('n1'), s.repo.sha('n2')].sort());
    // The rest of the history was not touched: still stamped by the first run.
    const old = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.commits)
      .where(eq(schema.commits.ingestedRunId, before));
    expect(old[0]?.n).toBe(storedBefore);
    // Blame ran for the source files whose content changed or appeared (SIDE.md is docs, which
    // blame skips), and for nothing else.
    expect([...s.spy.blames].sort()).toEqual(['src/a.ts', 'src/new.ts']);
    expect(s.llm.calls.length).toBeGreaterThan(0);
  });
});

describe('the pull request cursor', () => {
  const REPO = SCENARIO_REPO;
  const hour = 3_600_000;
  const BASE = Date.UTC(2024, 0, 1);

  function data(over: (prs: ReturnType<typeof fakePullRequest>[]) => void): FakeGithubData {
    const prs = Array.from({ length: 60 }, (_, i) => fakePullRequest(i + 1));
    const cursor = BASE + 60 * hour;
    // Updated inside the overlap window below the newest PR, and one hour below it (outside).
    prs.push(fakePullRequest(61, { updatedAt: new Date(cursor - 5 * 60_000).toISOString() }));
    over(prs);
    return { repo: REPO, pullRequests: prs, users: [fakeUser(1, 'ada')] };
  }

  test('a refresh reads one page, re-reads PRs inside the overlap, and leaves older ones alone', async () => {
    await resetDb(db);
    const repo = await buildScenario('linear');
    repos.push(repo);
    const github = switchableGithub(createFakeGithubApi(data(() => undefined)));
    env = await createTestEnv({ db, github });
    await env.serve(repo, REPO.owner, REPO.name);
    const first = createFakeGithubApi(data(() => undefined));
    github.use(first);
    await analyze(env.deps, REPO);
    // 61 pull requests at 25 per page.
    expect(first.callsOf('PullRequestsPage')).toHaveLength(3);
    const [cursorRow] = await db.select().from(schema.repos);
    expect(cursorRow?.prsCursor?.getTime()).toBe(BASE + 60 * hour);

    // Retitled without a newer `updatedAt`: PR 61 (5 minutes below the cursor) and PR 59 (an hour
    // below it). A new PR 62 is newer than the cursor.
    const changed = createFakeGithubApi(
      data((prs) => {
        for (const pr of prs) {
          if (pr.number === 61 || pr.number === 59) pr.title = `retitled ${pr.number}`;
        }
        prs.push(fakePullRequest(62, { updatedAt: new Date(BASE + 61 * hour).toISOString() }));
      }),
    );
    github.use(changed);
    await analyze(env.deps, REPO);

    expect(changed.callsOf('PullRequestsPage')).toHaveLength(1);
    const titles = await db
      .select({ number: schema.pullRequests.number, title: schema.pullRequests.title })
      .from(schema.pullRequests)
      .where(inArray(schema.pullRequests.number, [59, 61, 62]));
    const byNumber = Object.fromEntries(titles.map((t) => [t.number, t.title]));
    expect(byNumber).toEqual({ 59: 'PR 59', 61: 'retitled 61', 62: 'PR 62' });
    expect(PR_CURSOR_OVERLAP_MS).toBe(10 * 60 * 1000);
  });
});

describe('identities', () => {
  const ZED = { name: 'Zed Unlinked', email: 'zed@example.com' };

  /** Linear history with ada and bob, extended by `steps`; the fake knows ada, bob and cat. */
  async function linear(): Promise<{
    repo: FixtureRepo;
    github: ReturnType<typeof switchableGithub>;
    deps: WorkerDeps;
    fake: () => FakeGithubApi;
  }> {
    await resetDb(db);
    const repo = await buildScenario('linear');
    repos.push(repo);
    const github = switchableGithub(createFakeGithubApi(await githubDataFor(repo)));
    env = await createTestEnv({ db, github });
    await env.serve(repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
    const current = createFakeGithubApi(await githubDataFor(repo));
    github.use(current);
    await analyze(env.deps, SCENARIO_REPO);
    return { repo, github, deps: env.deps, fake: () => current };
  }

  const lookups = (api: FakeGithubApi) => [
    ...api.callsOf('ResolveEmails'),
    ...api.callsOf('LookupLogins'),
  ];

  test('only new aliases are looked up, and only expired cache entries again', async () => {
    const s = await linear();
    const publish = async (steps: FixtureStep[]) => {
      await s.repo.apply(steps);
      const api = createFakeGithubApi(await githubDataFor(s.repo));
      s.github.use(api);
      await env?.serve(s.repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
      return api;
    };

    // Nothing new: nothing to look up.
    const same = await publish([]);
    await analyze(s.deps, SCENARIO_REPO);
    expect(lookups(same)).toEqual([]);

    // A new author: exactly one lookup, for that author's commit.
    const api = await publish([
      {
        op: 'commit',
        id: 'zed1',
        message: 'feat: from zed',
        author: ZED,
        files: { 'z.ts': 'z\n' },
      },
    ]);
    await analyze(s.deps, SCENARIO_REPO);
    const calls = api.callsOf('ResolveEmails');
    expect(calls).toHaveLength(1);
    expect(Object.values(calls[0]?.vars ?? {})).toContain(s.repo.sha('zed1'));
    expect(api.callsOf('LookupLogins')).toEqual([]);
    const [cached] = await db
      .select()
      .from(schema.emailResolutions)
      .where(eq(schema.emailResolutions.status, 'not_found'));
    expect(cached?.expiresAt?.getTime()).toBe(FIXED_NOW.getTime() + 30 * DAY_MS);

    // Another refresh finds everything in the cache...
    const again = await publish([]);
    await analyze(s.deps, SCENARIO_REPO);
    expect(lookups(again)).toEqual([]);

    // ...until the "not found" answer expires.
    await db
      .update(schema.emailResolutions)
      .set({ expiresAt: new Date(FIXED_NOW.getTime() - DAY_MS) })
      .where(eq(schema.emailResolutions.status, 'not_found'));
    const expired = await publish([]);
    await analyze(s.deps, SCENARIO_REPO);
    expect(expired.callsOf('ResolveEmails')).toHaveLength(1);
  });

  test('an unlinked person who turns out to have an account is promoted in place, then merged when the account already exists', async () => {
    const s = await linear();
    const clock = { now: () => new Date(FIXED_NOW.getTime() + 60 * DAY_MS) };
    const later = { ...s.deps, clock };

    // Zed commits without any account GitHub can find.
    await s.repo.apply([
      {
        op: 'commit',
        id: 'zed1',
        message: 'feat: from zed',
        author: ZED,
        files: { 'z.ts': 'z\n' },
      },
    ]);
    const known = await githubDataFor(s.repo);
    s.github.use(createFakeGithubApi(known));
    await env?.serve(s.repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
    await analyze(s.deps, SCENARIO_REPO);
    const [unlinked] = await db
      .select()
      .from(schema.people)
      .where(eq(schema.people.kind, 'unlinked'));
    expect(unlinked).toMatchObject({ githubUserId: null, login: null });
    const zedId = unlinked?.id as number;

    // GitHub now knows the address (the cached "not found" has expired by the clock).
    const account = fakeUser(77, 'zed', { name: 'Zed Linked' });
    const withAccount = (extra: Partial<FakeGithubData> = {}): FakeGithubData => ({
      ...known,
      commits: [
        ...(known.commits ?? []).map((c) =>
          c.sha === s.repo.sha('zed1') ? { ...c, author: account } : c,
        ),
      ],
      users: [...(known.users ?? []), account],
      ...extra,
    });
    s.github.use(createFakeGithubApi(withAccount()));
    await analyze(later, SCENARIO_REPO);

    // Promoted: the same row (so every `~id` link and run keeps working) now has the account.
    const [promoted] = await db.select().from(schema.people).where(eq(schema.people.id, zedId));
    expect(promoted).toMatchObject({
      githubUserId: 77,
      login: 'zed',
      kind: 'user',
      unlinkedKey: null,
      mergedIntoPersonId: null,
    });
    const run2 = await liveRunOf(SCENARIO_REPO.id);
    const stats = await db
      .select()
      .from(schema.runPersonStats)
      .where(and(eq(schema.runPersonStats.runId, run2), eq(schema.runPersonStats.personId, zedId)));
    expect(stats).toHaveLength(1);
  });

  test('an account that pull request ingestion already created takes over: the unlinked row is merged and collected', async () => {
    const s = await linear();
    // Two refreshes use the same repository; the third finds an account for zed's address, whose
    // person row (from a pull request) is already there, so the unlinked row is merged into it.
    await s.repo.apply([
      {
        op: 'commit',
        id: 'zed1',
        message: 'feat: from zed',
        author: ZED,
        files: { 'z.ts': 'z\n' },
      },
    ]);
    const known = await githubDataFor(s.repo);
    const account = fakeUser(77, 'zed', { name: 'Zed Linked' });
    const zedPr = fakePullRequest(5, { author: account });
    s.github.use(
      createFakeGithubApi({
        ...known,
        pullRequests: [zedPr],
        users: [...(known.users ?? []), account],
      }),
    );
    await env?.serve(s.repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
    await analyze(s.deps, SCENARIO_REPO);
    const [unlinked] = await db
      .select()
      .from(schema.people)
      .where(eq(schema.people.kind, 'unlinked'));
    const [linked] = await db
      .select()
      .from(schema.people)
      .where(eq(schema.people.githubUserId, 77));
    expect(unlinked?.mergedIntoPersonId).toBeNull();
    expect(linked?.login).toBe('zed');

    const clock = mutableClock(new Date(FIXED_NOW.getTime() + 60 * DAY_MS));
    const later = { ...s.deps, clock };
    s.github.use(
      createFakeGithubApi({
        ...known,
        pullRequests: [zedPr],
        commits: (known.commits ?? []).map((c) =>
          c.sha === s.repo.sha('zed1') ? { ...c, author: account } : c,
        ),
        users: [...(known.users ?? []), account],
      }),
    );
    await analyze(later, SCENARIO_REPO);

    const [merged] = await db
      .select()
      .from(schema.people)
      .where(eq(schema.people.id, unlinked?.id as number));
    expect(merged?.mergedIntoPersonId).toBe(linked?.id);
    const [alias] = await db
      .select()
      .from(schema.personAliases)
      .where(eq(schema.personAliases.emailHmac, await zedHmac()));
    expect(alias?.personId).toBe(linked?.id);
    const run3 = await liveRunOf(SCENARIO_REPO.id);
    const listed = await db
      .select({ personId: schema.runPersonStats.personId })
      .from(schema.runPersonStats)
      .where(eq(schema.runPersonStats.runId, run3));
    expect(listed.map((p) => p.personId)).toContain(linked?.id);
    expect(listed.map((p) => p.personId)).not.toContain(unlinked?.id);

    // The merged row stays while a retained run still lists it, and goes with the last such run.
    expect(
      await db
        .select()
        .from(schema.people)
        .where(eq(schema.people.id, unlinked?.id as number)),
    ).toHaveLength(1);
    clock.set(new Date(FIXED_NOW.getTime() + 61 * DAY_MS));
    await analyze(later, SCENARIO_REPO);
    clock.set(new Date(FIXED_NOW.getTime() + 62 * DAY_MS));
    await analyze(later, SCENARIO_REPO);
    expect(
      await db
        .select()
        .from(schema.people)
        .where(eq(schema.people.id, unlinked?.id as number)),
    ).toHaveLength(0);
  });

  async function zedHmac(): Promise<string> {
    const { hmacEmail } = await import('@shiplog/core');
    return hmacEmail('worker-test-hmac-key-worker-test-hmac', ZED.email);
  }
});

describe('a force-push', () => {
  // History A: c1, c2, c3. History B: c1, then c2 and c3 recreated (same content, new commits).
  const A: FixtureStep[] = [
    {
      op: 'commit',
      id: 'c1',
      message: 'feat: base',
      author: ADA,
      files: { 'a.ts': 'a1\na2\na3\n', 'b.ts': 'b1\nb2\nb3\n' },
    },
    {
      op: 'commit',
      id: 'c2',
      message: 'fix: a',
      author: BOB,
      files: { 'a.ts': 'a1\na2\na3\na4\na5\n' },
    },
    { op: 'commit', id: 'c3', message: 'feat: c', author: ADA, files: { 'c.ts': 'c1\nc2\n' } },
  ];
  const B: FixtureStep[] = [
    { op: 'forcePush', to: 'c1' },
    {
      op: 'commit',
      id: 'c2b',
      message: 'fix: a again',
      author: BOB,
      files: { 'a.ts': 'a1\na2\na3\na4\na5\n' },
    },
    {
      op: 'commit',
      id: 'c3b',
      message: 'feat: c again',
      author: ADA,
      files: { 'c.ts': 'c1\nc2\n' },
    },
  ];

  test('drops the dropped commits with their facts, re-blames only files whose lines pointed to them, and warns', async () => {
    await resetDb(db);
    const repo = await createFixtureRepo(A);
    repos.push(repo);
    const github = switchableGithub(createFakeGithubApi(await githubDataFor(repo)));
    env = await createTestEnv({ db, github });
    const spy = spyOnGit(env.deps.git);
    const deps = { ...env.deps, git: spy };
    await env.serve(repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
    await analyze(deps, SCENARIO_REPO);
    const dropped = [repo.sha('c2'), repo.sha('c3')];
    const blameOfB = await db
      .select()
      .from(schema.blameFiles)
      .where(eq(schema.blameFiles.path, 'b.ts'));
    expect(blameOfB).toHaveLength(1);

    await repo.apply(B);
    github.use(createFakeGithubApi(await githubDataFor(repo)));
    await env.serve(repo, SCENARIO_REPO.owner, SCENARIO_REPO.name);
    spy.reset();
    const second = await analyze(deps, SCENARIO_REPO);

    expect(second.kind).toBe('incremental');
    expect(second.warnings).toContain('history_rewritten');
    // Exactly the commits that were not stored are read.
    expect(spy.logs).toHaveLength(1);
    const read = (spy.logs[0] as { shas: string[] }).shas;
    expect(read.sort()).toEqual([repo.sha('c2b'), repo.sha('c3b')].sort());
    const run = await getRunRecord(db, await liveRunOf(SCENARIO_REPO.id));
    expect(run?.fromSha).toBe(repo.sha('c1'));

    // The dropped commits are gone, with their authors and file changes.
    for (const table of [schema.commits, schema.commitAuthors, schema.fileChanges]) {
      const rows = await db.select().from(table).where(inArray(table.sha, dropped));
      expect(rows).toHaveLength(0);
    }
    expect(await db.select().from(schema.commits)).toHaveLength(3);

    // Files whose blame named a dropped commit are blamed again (a.ts and c.ts, whose content is
    // unchanged); b.ts only names c1 and keeps its cached row.
    expect([...spy.blames].sort()).toEqual(['a.ts', 'c.ts']);
    const segments = await db.select().from(schema.blameSegments);
    const reachable = new Set((await repo.git(['rev-list', 'HEAD'])).split('\n').filter(Boolean));
    expect(segments.length).toBeGreaterThan(0);
    for (const segment of segments) expect(reachable.has(segment.commitSha)).toBe(true);
    const kept = await db
      .select()
      .from(schema.blameFiles)
      .where(eq(schema.blameFiles.path, 'b.ts'));
    expect(kept[0]?.computedAt).toEqual(blameOfB[0]?.computedAt);

    // Ownership follows the new commits: bob owns a.ts lines 4-5 through the recreated commit.
    const [bob] = await db
      .select({ lines: schema.runPersonStats.survivingLines })
      .from(schema.runPersonStats)
      .innerJoin(schema.people, eq(schema.people.id, schema.runPersonStats.personId))
      .where(
        and(
          eq(schema.runPersonStats.runId, await liveRunOf(SCENARIO_REPO.id)),
          eq(schema.people.githubUserId, 2),
        ),
      );
    expect(bob?.lines).toBe(2);
  });
});

// Cases where the stored history is not what the last analysis would have left, or HEAD's history
// is not an extension of it (ARCHITECTURE §6, ADR 0013).
describe('repairs and edge cases', () => {
  const { owner, name } = SCENARIO_REPO;

  interface Env {
    repo: FixtureRepo;
    deps: WorkerDeps;
    spy: GitSpy;
    github: ReturnType<typeof switchableGithub>;
    /** Publishes the repository's current state and its commits to the fake GitHub. */
    publish(): Promise<void>;
  }

  async function setup(steps: FixtureStep[], config?: Record<string, string>): Promise<Env> {
    await resetDb(db);
    const repo = await createFixtureRepo(steps);
    repos.push(repo);
    const github = switchableGithub(createFakeGithubApi(await githubDataFor(repo)));
    env = await createTestEnv({ db, github, config });
    const spy = spyOnGit(env.deps.git);
    const publish = async () => {
      github.use(createFakeGithubApi(await githubDataFor(repo)));
      await env?.serve(repo, owner, name);
    };
    await publish();
    return { repo, deps: { ...env.deps, git: spy }, spy, github, publish };
  }

  const storedShas = async () =>
    (await db.select({ sha: schema.commits.sha }).from(schema.commits)).map((c) => c.sha).sort();
  const reachable = async (repo: FixtureRepo) =>
    (await repo.git(['rev-list', '--no-merges', 'HEAD'])).split('\n').filter(Boolean).sort();
  const lines = (n: number, p = 'l') =>
    Array.from({ length: n }, (_, i) => `${p}${i + 1}\n`).join('');

  const THREE: FixtureStep[] = [
    { op: 'commit', id: 'c1', message: 'feat: one', author: ADA, files: { 'a.ts': lines(3) } },
    { op: 'commit', id: 'c2', message: 'feat: two', author: BOB, files: { 'b.ts': lines(3) } },
    { op: 'commit', id: 'c3', message: 'feat: three', author: ADA, files: { 'c.ts': lines(3) } },
  ];

  /** Everything a snapshot comparison needs: equal to a forced full run on the same database. */
  async function expectEqualsFullRun(deps: WorkerDeps): Promise<void> {
    const incremental = await readSnapshot(db, SCENARIO_REPO.id, await liveRunOf(SCENARIO_REPO.id));
    await db.execute(sql`delete from blame_files where repo_id = ${SCENARIO_REPO.id}`);
    await analyze(deps, { owner, name, kind: 'full' });
    const full = await readSnapshot(db, SCENARIO_REPO.id, await liveRunOf(SCENARIO_REPO.id));
    expect(differingTables(incremental, full)).toEqual([]);
  }

  test('a stored commit that went missing is repaired by reconcile, with HEAD moved or not', async () => {
    const s = await setup(THREE);
    await analyze(s.deps, SCENARIO_REPO);
    const all = await storedShas();
    expect(all).toHaveLength(3);

    // HEAD did not move, but a stored commit is gone: the "unchanged" shortcut must not apply.
    await db.delete(schema.commits).where(eq(schema.commits.sha, s.repo.sha('c2')));
    s.spy.reset();
    await analyze(s.deps, SCENARIO_REPO);
    expect(await storedShas()).toEqual(all);
    expect(s.spy.logs).toContainEqual({ shas: [s.repo.sha('c2')] });
    const files = await db
      .select()
      .from(schema.fileChanges)
      .where(eq(schema.fileChanges.sha, s.repo.sha('c2')));
    expect(files.map((f) => f.path)).toEqual(['b.ts']);

    // With new commits as well: the increment is read, then the missing one.
    await db.delete(schema.commits).where(eq(schema.commits.sha, s.repo.sha('c1')));
    await s.repo.apply([
      { op: 'commit', id: 'c4', message: 'feat: four', author: CAT, files: { 'd.ts': lines(2) } },
    ]);
    await s.publish();
    s.spy.reset();
    await analyze(s.deps, SCENARIO_REPO);
    expect(await storedShas()).toEqual(await reachable(s.repo));
    expect(s.spy.logs).toEqual([
      { range: `${s.repo.sha('c3')}..${s.repo.sha('c4')}` },
      { shas: [s.repo.sha('c1')] },
    ]);
    await expectEqualsFullRun(s.deps);
  });

  test('a refresh after a run that failed after scanning some new commits converges', async () => {
    const s = await setup(THREE);
    await analyze(s.deps, SCENARIO_REPO);
    await s.repo.apply([
      { op: 'commit', id: 'c4', message: 'feat: four', author: BOB, files: { 'd.ts': lines(2) } },
      { op: 'commit', id: 'c5', message: 'feat: five', author: CAT, files: { 'e.ts': lines(2) } },
    ]);
    await s.publish();
    const before = await db.select().from(schema.repos);

    // The stage writes the new commits, then dies (a non-retryable error from its progress call).
    const failing = await startRun(db, { owner, name, at: s.deps.clock.now() });
    expect(failing.kind).toBe('incremental');
    const dies: StageFn = (ctx) =>
      STAGE_FNS.scanning_history({
        ...ctx,
        progress: async (p) => {
          if (p.label === 'Reading commit history') throw new AppError('GITHUB_AUTH', 'boom');
          await ctx.progress(p);
        },
      });
    const result = await driveRun(s.deps, failing.runId, { stages: { scanning_history: dies } });
    expect(result.terminalError?.code).toBe('GITHUB_AUTH');
    expect((await getRunRecord(db, failing.runId))?.status).toBe('failed');
    // The new commits are stored, but the repository still says it was analyzed at the old HEAD.
    expect(await storedShas()).toEqual(await reachable(s.repo));
    const [after] = await db.select().from(schema.repos);
    expect(after?.lastAnalyzedSha).toBe(before[0]?.lastAnalyzedSha);
    expect(after?.currentRunId).toBe(before[0]?.currentRunId);

    s.spy.reset();
    const next = await analyze(s.deps, SCENARIO_REPO);
    expect(next.kind).toBe('incremental');
    expect(s.spy.logs).toEqual([{ range: `${s.repo.sha('c3')}..${s.repo.sha('c5')}` }]);
    expect(await storedShas()).toEqual(await reachable(s.repo));
    await expectEqualsFullRun(s.deps);
  });

  describe('MAX_COMMITS', () => {
    test('a history that crosses the cap is scanned in full; a capped history that did not move is not read at all; raising the cap repairs it', async () => {
      const s = await setup(THREE, { MAX_COMMITS: '4' });
      expect((await analyze(s.deps, SCENARIO_REPO)).warnings).not.toContain('history_truncated');
      await s.repo.apply([
        { op: 'commit', id: 'c4', message: 'feat: four', author: BOB, files: { 'd.ts': lines(2) } },
        { op: 'commit', id: 'c5', message: 'feat: five', author: CAT, files: { 'e.ts': lines(2) } },
      ]);
      await s.publish();

      // Five commits, a cap of four: the newest four are kept, whatever the run kind says.
      s.spy.reset();
      const crossing = await analyze(s.deps, SCENARIO_REPO);
      expect(crossing.kind).toBe('incremental');
      expect(crossing.warnings).toContain('history_truncated');
      expect(s.spy.logs).toEqual([{ range: s.repo.sha('c5') }]);
      const newest = (await reachable(s.repo)).filter((sha) => sha !== s.repo.sha('c1'));
      expect(await storedShas()).toEqual(newest);

      // Nothing moved and the stored count is the cap: no history walk, no blame.
      s.spy.reset();
      const idle = await analyze(s.deps, SCENARIO_REPO);
      expect(idle.warnings).toContain('history_truncated');
      expect(s.spy.logs).toEqual([]);
      expect(s.spy.blames).toEqual([]);
      expect(await storedShas()).toEqual(newest);

      // A raised cap: the stored history is one commit short, so it is repaired, not trusted.
      const raised = { ...s.deps, config: { ...s.deps.config, maxCommits: 100 } };
      s.spy.reset();
      const repaired = await analyze(raised, SCENARIO_REPO);
      expect(repaired.warnings).not.toContain('history_truncated');
      expect(s.spy.logs).toContainEqual({ shas: [s.repo.sha('c1')] });
      expect(await storedShas()).toEqual(await reachable(s.repo));
      await expectEqualsFullRun(raised);
    });
  });

  test('a force-push to unrelated history (no merge-base) replaces everything', async () => {
    const s = await setup(THREE);
    await analyze(s.deps, SCENARIO_REPO);
    const old = await storedShas();

    // A brand new root: `main` now points to a history that shares no commit with the old one.
    await s.repo.git(['checkout', '--orphan', 'unrelated']);
    await s.repo.git(['rm', '-rf', '--quiet', '.']);
    await s.repo.apply([
      {
        op: 'commit',
        id: 'u1',
        message: 'feat: new root',
        author: CAT,
        files: { 'z.ts': lines(4) },
      },
      { op: 'commit', id: 'u2', message: 'feat: next', author: BOB, files: { 'y.ts': lines(2) } },
    ]);
    await s.repo.git(['branch', '-D', 'main']);
    await s.repo.git(['branch', '-m', 'main']);
    expect(
      await s.repo.git(['merge-base', '--is-ancestor', old[0] as string, 'HEAD']).catch(() => 'no'),
    ).toBe('no');
    await s.publish();

    s.spy.reset();
    const result = await analyze(s.deps, SCENARIO_REPO);

    expect(result.kind).toBe('incremental');
    expect(result.warnings).toContain('history_rewritten');
    expect(s.spy.logs).toHaveLength(1);
    expect((s.spy.logs[0] as { shas: string[] }).shas.sort()).toEqual(
      [s.repo.sha('u1'), s.repo.sha('u2')].sort(),
    );
    const run = await getRunRecord(db, await liveRunOf(SCENARIO_REPO.id));
    expect(run?.fromSha).toBeNull();
    expect(await storedShas()).toEqual(await reachable(s.repo));
    for (const sha of old) expect(await storedShas()).not.toContain(sha);
    // Everything the old files blamed is gone from the cache.
    const paths = (await db.select().from(schema.blameFiles)).map((b) => b.path).sort();
    expect(paths).toEqual(['y.ts', 'z.ts']);
    await expectEqualsFullRun(s.deps);
  });

  test('an evil merge that owns blame lines and is then dropped has its blame rows cleaned up', async () => {
    const s = await setup([
      { op: 'commit', id: 'base', message: 'feat: base', author: ADA, files: { 'a.ts': lines(3) } },
      { op: 'branch', name: 'feature' },
      {
        op: 'commit',
        id: 'f1',
        message: 'feat: feature',
        author: BOB,
        files: { 'f.ts': lines(2) },
      },
      { op: 'checkout', name: 'main' },
      { op: 'commit', id: 'm1', message: 'feat: main', author: ADA, files: { 'm.ts': lines(2) } },
    ]);
    // A merge that also adds a file neither parent has: git blame attributes its lines to the merge.
    const evil = 'evil 1\nevil 2\nevil 3\n';
    await s.repo.git(['merge', '--no-ff', '--no-commit', 'feature']);
    await writeFile(join(s.repo.dir, 'evil.ts'), evil);
    await s.repo.git(['add', '-A']);
    await s.repo.git(['commit', '-q', '-m', 'Merge feature, with a hand edit']);
    const merge = (await s.repo.git(['rev-parse', 'HEAD'])).trim();
    await s.publish();
    await analyze(s.deps, SCENARIO_REPO);

    const owned = await db
      .select()
      .from(schema.blameSegments)
      .where(eq(schema.blameSegments.path, 'evil.ts'));
    expect(owned.map((r) => r.commitSha)).toEqual([merge]);
    // The merge is not a stored commit, which is why its lines are not credited to anyone.
    expect(await storedShas()).not.toContain(merge);

    // The merge is dropped; the same file comes back through an ordinary commit.
    await s.repo.apply([
      { op: 'forcePush', to: 'm1' },
      {
        op: 'commit',
        id: 'e1',
        message: 'feat: evil file',
        author: CAT,
        files: { 'evil.ts': evil },
      },
    ]);
    await s.publish();
    s.spy.reset();
    const result = await analyze(s.deps, SCENARIO_REPO);

    expect(result.warnings).toContain('history_rewritten');
    // Same blob, new history: only the file whose lines named the dropped merge is blamed again.
    expect(s.spy.blames).toEqual(['evil.ts']);
    const after = await db
      .select()
      .from(schema.blameSegments)
      .where(eq(schema.blameSegments.path, 'evil.ts'));
    expect(after.map((r) => r.commitSha)).toEqual([s.repo.sha('e1')]);
    const stray = await db.execute<{ sha: string }>(
      sql`select distinct commit_sha as sha from blame_segments where commit_sha = ${merge}`,
    );
    expect(stray).toHaveLength(0);
    await expectEqualsFullRun(s.deps);
  });
});
