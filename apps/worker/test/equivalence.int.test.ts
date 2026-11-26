// The gate of incremental refresh (ROADMAP Task 16): an incremental run leaves exactly the tables a
// full run on the same history leaves. The harness (helpers/equivalence.ts, helpers/advances.ts)
// takes every fixture scenario of `@shiplog/git/testing`, analyzes it (state A), and advances the
// same repository through four kinds of change, one after the other:
//
//   append          new commits: a plain one, a merge-commit PR, a squash with co-authors, renames...
//   config-partial  a generated marker in an existing file, a blame-ignore list, a .mailmap
//   config-all      a .gitattributes and .mailmap change (every stored classification may differ)
//   rewrite         a force-push back to the first commit, then new work on the rewritten history
//
// After each advance the repository is analyzed incrementally, and its `run_*` tables and base
// facts are captured. Then a full run is forced on the same repository (with the blame cache
// emptied, so blame is recomputed too) and captured the same way; the two must be equal by natural
// key, ignoring ids and bookkeeping timestamps. For a few scenarios the final state is also
// analyzed from scratch in an empty database.

import { closeDb, type Db } from '@shiplog/db';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { buildScenario, CAT } from '@shiplog/git/testing/scenarios';
import { createFakeGithubApi } from '@shiplog/github/testing';
import { createFakeProvider } from '@shiplog/llm/testing';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { ACME_REPO, acmeGithubData, buildAcme, USERS } from './helpers/acme';
import {
  ADVANCE_KINDS,
  ADVANCES,
  type AdvanceKind,
  githubDataFor,
  SCENARIO_NAMES,
  SCENARIO_REPO,
  type ScenarioName,
} from './helpers/advances';
import { createTestEnv, FIXED_NOW, type TestEnv } from './helpers/env';
import { differingTables, readSnapshot, type Snapshot } from './helpers/equivalence';
import {
  analyze,
  type GitSpy,
  mutableClock,
  spyOnGit,
  switchableGithub,
} from './helpers/incremental';

let db: Db;
let env: TestEnv | null = null;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await closeDb(db);
});
afterEach(async () => {
  await env?.close();
  env = null;
});

const { owner, name } = SCENARIO_REPO;

async function liveRunId(): Promise<string> {
  const [row] = await db.execute<{ id: string }>(
    sql`select current_run_id as id from repos where id = ${SCENARIO_REPO.id}`,
  );
  if (!row) throw new Error('repository has no live run');
  return row.id;
}

async function isRewrite(
  repo: { git(args: string[]): Promise<string> },
  old: string,
): Promise<boolean> {
  try {
    await repo.git(['merge-base', '--is-ancestor', old, 'HEAD']);
    return false;
  } catch {
    return true;
  }
}

/**
 * Analyzes the scenario, then advances it through every kind of change. At each step: incremental
 * run, snapshot, forced full run with an empty blame cache, snapshot, compare. Returns the last
 * incremental snapshot and the repository's final state for a comparison with an empty database.
 */
async function runChain(
  scenario: ScenarioName,
  kinds: readonly AdvanceKind[],
  opts: { forcedFull: boolean } = { forcedFull: true },
): Promise<{ last: Snapshot; repo: Awaited<ReturnType<typeof buildScenario>> }> {
  const repo = await buildScenario(scenario);
  await resetDb(db);
  const github = switchableGithub(createFakeGithubApi(await githubDataFor(repo)));
  env = await createTestEnv({ db, github });
  const spy: GitSpy = spyOnGit(env.deps.git);
  const deps = { ...env.deps, git: spy };
  await env.serve(repo, owner, name);
  expect((await analyze(deps, { owner, name })).kind).toBe('full');

  let last: Snapshot | null = null;
  for (const kind of kinds) {
    const oldHead = (await repo.git(['rev-parse', 'HEAD'])).trim();
    await repo.apply(await ADVANCES[kind](repo, scenario));
    const newHead = (await repo.git(['rev-parse', 'HEAD'])).trim();
    github.use(createFakeGithubApi(await githubDataFor(repo)));
    await env.serve(repo, owner, name);

    spy.reset();
    const refreshed = await analyze(deps, { owner, name });
    expect(refreshed.kind, `${kind}: run kind`).toBe('incremental');
    const rewritten = await isRewrite(repo, oldHead);
    expect(refreshed.warnings.includes('history_rewritten'), `${kind}: history_rewritten`).toBe(
      rewritten,
    );
    // Only what is new is read: the range after the last analyzed commit, or (after a
    // force-push) exactly the commits that were not stored. Nothing at all when HEAD stood still.
    expect(spy.logs.length, `${kind}: history walks`).toBeLessThanOrEqual(1);
    if (!rewritten && oldHead !== newHead) {
      expect(spy.logs, `${kind}: selection`).toEqual([{ range: `${oldHead}..${newHead}` }]);
    }
    last = await readSnapshot(db, SCENARIO_REPO.id, await liveRunId());

    if (!opts.forcedFull) continue;

    // The forced full run starts from nothing but the stored facts: no blame cache, no cached
    // email resolutions, no cached repository metadata.
    await db.execute(sql`delete from blame_files where repo_id = ${SCENARIO_REPO.id}`);
    await db.execute(sql`delete from email_resolutions`);
    await db.execute(
      sql`delete from http_etags where key = ${`get /repos/${owner}/${name}`.toLowerCase()}`,
    );
    expect((await analyze(deps, { owner, name, kind: 'full' })).kind).toBe('full');
    const full = await readSnapshot(db, SCENARIO_REPO.id, await liveRunId());
    expect(differingTables(last, full), `${scenario} ${kind}`).toEqual([]);
  }
  if (!last) throw new Error('no advance was run');
  return { last, repo };
}

describe.each(SCENARIO_NAMES)('scenario %s', (scenario) => {
  test('every kind of change: an incremental run equals a full run', {
    timeout: 300_000,
  }, async () => {
    const { repo } = await runChain(scenario, ADVANCE_KINDS);
    await repo.dispose();
  });
});

/** Scenarios whose history is changed four times by incremental runs only. */
const PURE_CHAIN: readonly ScenarioName[] = [
  'linear',
  'merge-commit-pr',
  'force-push',
  'generated-vendored',
  'mailmap-noreply',
  'bots',
  'revert',
];

describe('incremental on top of incremental', () => {
  // append, config-partial, config-all, rewrite: every run builds on the previous incremental run,
  // with no full run in between. The final state is then analyzed from scratch in an empty
  // database, so whatever the four increments left behind is compared with a clean full run.
  test.each(PURE_CHAIN)(
    '%s: four incremental runs equal one full run on an empty database',
    {
      timeout: 300_000,
    },
    async (scenario) => {
      const { last, repo } = await runChain(scenario, ADVANCE_KINDS, { forcedFull: false });
      try {
        await env?.close();
        env = null;
        await resetDb(db);
        env = await createTestEnv({ db, github: createFakeGithubApi(await githubDataFor(repo)) });
        await env.serve(repo, owner, name);
        expect((await analyze(env.deps, { owner, name })).kind).toBe('full');
        const fresh = await readSnapshot(db, SCENARIO_REPO.id, await liveRunId());
        expect(differingTables(last, fresh), `${scenario} from scratch`).toEqual([]);
      } finally {
        await repo.dispose();
      }
    },
  );
});

describe('pull requests and issues', () => {
  const hours = (n: number): string => new Date(Date.UTC(2024, 1, 1, n)).toISOString();

  test('new, merged and updated pull requests between two runs: an incremental run equals a full run', {
    timeout: 300_000,
  }, async () => {
    await resetDb(db);
    const repo = await buildAcme();
    try {
      const dataA = acmeGithubData(repo);
      const github = switchableGithub(createFakeGithubApi(dataA));
      const clock = mutableClock(FIXED_NOW);
      env = await createTestEnv({ db, github, clock, llm: createFakeProvider() });
      const deps = { ...env.deps, git: spyOnGit(env.deps.git) };
      await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
      await analyze(deps, ACME_REPO);

      // State B: a new squash-merged PR (#5, with a closing issue), PR #3 merged by the commit that
      // already carries its number, and PR #1 with one more review.
      await repo.apply([
        {
          op: 'commit',
          id: 'w1',
          message: 'feat: add widget (#5)',
          author: CAT,
          files: { 'src/widget.ts': 'w1\nw2\nw3\n' },
        },
      ]);
      const pullRequests = (dataA.pullRequests ?? []).map((pr) => {
        if (pr.number === 3) {
          return {
            ...pr,
            state: 'MERGED' as const,
            mergedBy: USERS.ada,
            mergedAt: hours(48),
            closedAt: hours(48),
            updatedAt: hours(50),
            mergeCommitSha: repo.sha('dan1'),
            files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
            commits: [{ sha: repo.sha('dan1'), author: USERS.dan }],
          };
        }
        if (pr.number === 1) {
          return {
            ...pr,
            updatedAt: hours(40),
            reviews: [
              ...(pr.reviews ?? []),
              {
                id: 505,
                state: 'APPROVED' as const,
                submittedAt: hours(39),
                body: 'ship it',
                author: USERS.cat,
              },
            ],
          };
        }
        return pr;
      });
      pullRequests.push({
        nodeId: 'PR_5',
        id: 1005,
        number: 5,
        title: 'feat: add widget',
        state: 'MERGED',
        author: USERS.cat,
        mergedBy: USERS.ada,
        createdAt: hours(55),
        updatedAt: hours(60),
        mergedAt: hours(58),
        closedAt: hours(58),
        mergeCommitSha: repo.sha('w1'),
        labels: ['Feature'],
        closingIssues: [{ nodeId: 'I_8', number: 8 }],
        files: [{ path: 'src/widget.ts', additions: 3, deletions: 0 }],
        commits: [{ sha: repo.sha('w1'), author: USERS.cat }],
        reviews: [
          { id: 506, state: 'APPROVED', submittedAt: hours(57), body: 'good', author: USERS.bob },
        ],
      });
      const dataB = {
        ...dataA,
        commits: [...(dataA.commits ?? []), { sha: repo.sha('w1'), author: USERS.cat }],
        pullRequests,
        issues: [
          ...(dataA.issues ?? []),
          {
            nodeId: 'I_8',
            id: 5008,
            number: 8,
            title: 'Widget wanted',
            state: 'CLOSED' as const,
            stateReason: 'COMPLETED',
            createdAt: hours(50),
            closedAt: hours(58),
            updatedAt: hours(58),
            author: USERS.grace,
            comments: 1,
            reactions: 0,
            participants: 2,
          },
        ],
      };
      github.use(createFakeGithubApi(dataB));
      await env.serve(repo, ACME_REPO.owner, ACME_REPO.name);
      clock.set(new Date(FIXED_NOW.getTime() + 86_400_000));

      const refreshed = await analyze(deps, ACME_REPO);
      expect(refreshed.kind).toBe('incremental');
      const incrementalRun = await liveRunOfRepo(ACME_REPO.id);
      const incremental = await readSnapshot(db, ACME_REPO.id, incrementalRun);
      // The new PR and the updated ones really arrived.
      expect((incremental.facts.pull_requests ?? []).map((row) => row.number)).toEqual([
        1, 2, 3, 4, 5,
      ]);
      expect((incremental.facts.pr_reviews ?? []).some((row) => row.gh_id === 505)).toBe(true);
      expect((incremental.facts.issues ?? []).map((row) => row.number)).toEqual([7, 8]);

      await db.execute(sql`delete from blame_files where repo_id = ${ACME_REPO.id}`);
      clock.set(new Date(FIXED_NOW.getTime() + 2 * 86_400_000));
      expect((await analyze(deps, { ...ACME_REPO, kind: 'full' })).kind).toBe('full');
      const full = await readSnapshot(db, ACME_REPO.id, await liveRunOfRepo(ACME_REPO.id));
      expect(differingTables(incremental, full)).toEqual([]);
    } finally {
      await repo.dispose();
    }
  });
});

async function liveRunOfRepo(repoId: number): Promise<string> {
  const [row] = await db.execute<{ id: string }>(
    sql`select current_run_id as id from repos where id = ${repoId}`,
  );
  if (!row) throw new Error('repository has no live run');
  return row.id;
}
