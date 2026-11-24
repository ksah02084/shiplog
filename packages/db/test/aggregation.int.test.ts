import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  commitAuthors,
  commits,
  fileChanges,
  people,
  personAliases,
  prCommits,
  prFiles,
  prReviews,
  pullRequests,
  repos,
  runAreaPersonWeekly,
  runFeatureClusters,
  runFiles,
  runPersonStats,
  runPrs,
  runs,
} from '../src/schema';
import {
  buildCommit,
  buildCommitAuthor,
  buildFileChange,
  buildPerson,
  buildPersonAlias,
  buildPrFile,
  buildPrReview,
  buildPullRequest,
  buildRepo,
  buildRun,
  buildRunPersonStats,
  fakeSha,
  resetDb,
  setupTestDb,
} from '../src/testing';
import {
  getCommitOrders,
  getPersonKinds,
  getPrCreditEvidence,
  getRenameEvents,
  getRevertEdges,
  getReviewPairs,
  streamCommits,
  streamPrFiles,
} from '../src/worker';
import {
  copyRows,
  deleteRunAggregates,
  writeRunAreaPersonWeekly,
  writeRunFiles,
  writeRunPersonStats,
  writeRunPrs,
} from '../src/write';
import { countRows } from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 0, 5, hour, minute));

async function newRepo(): Promise<number> {
  const [repo] = await db.insert(repos).values(buildRepo()).returning();
  if (!repo) throw new Error('repo insert failed');
  return repo.id;
}

async function newPerson(over: Partial<typeof people.$inferInsert> = {}): Promise<number> {
  const [person] = await db.insert(people).values(buildPerson(over)).returning();
  if (!person) throw new Error('person insert failed');
  return person.id;
}

describe('streamCommits', () => {
  test('pages in (authored_at, sha) order without skipping commits that share a timestamp', async () => {
    const repoId = await newRepo();
    const ada = await newPerson();
    await db
      .insert(personAliases)
      .values(buildPersonAlias({ repoId, personId: ada, emailHmac: 'ada' }));
    // Seven commits, four of them at the same instant, so page boundaries fall inside a tie.
    const times = [at(9), at(10), at(10), at(10), at(10), at(11), at(12)];
    const shas = times.map((_, i) => fakeSha(100 + i));
    await db
      .insert(commits)
      .values(shas.map((sha, i) => buildCommit({ repoId, sha, authoredAt: times[i] })));
    await db
      .insert(commitAuthors)
      .values(shas.map((sha) => buildCommitAuthor({ repoId, sha, emailHmac: 'ada' })));
    await db
      .insert(fileChanges)
      .values([
        buildFileChange({ repoId, sha: shas[6] as string, path: 'b.ts' }),
        buildFileChange({ repoId, sha: shas[6] as string, path: 'a.ts' }),
      ]);

    const seen: string[] = [];
    let pages = 0;
    for await (const page of streamCommits(db, { repoId, pageSize: 3 })) {
      pages += 1;
      for (const commit of page) seen.push(commit.sha);
    }
    expect(seen).toEqual(
      [...shas].sort((a, b) => {
        const ta = times[shas.indexOf(a)] as Date;
        const tb = times[shas.indexOf(b)] as Date;
        return ta.getTime() - tb.getTime() || (a < b ? -1 : 1);
      }),
    );
    expect(pages).toBe(3);
  });

  test('attaches credited persons through aliases and files in path order', async () => {
    const repoId = await newRepo();
    const ada = await newPerson();
    const bob = await newPerson();
    await db
      .insert(personAliases)
      .values([
        buildPersonAlias({ repoId, personId: ada, emailHmac: 'ada' }),
        buildPersonAlias({ repoId, personId: bob, emailHmac: 'bob' }),
      ]);
    const sha = fakeSha(1);
    await db.insert(commits).values(buildCommit({ repoId, sha, prNumber: 4, isSweep: true }));
    await db
      .insert(commitAuthors)
      .values([
        buildCommitAuthor({ repoId, sha, emailHmac: 'ada', role: 'author' }),
        buildCommitAuthor({ repoId, sha, emailHmac: 'bob', role: 'coauthor' }),
        buildCommitAuthor({ repoId, sha, emailHmac: 'unknown', role: 'coauthor' }),
      ]);
    await db.insert(fileChanges).values([
      buildFileChange({
        repoId,
        sha,
        path: 'z.ts',
        additions: null,
        deletions: null,
        fileClass: 'binary',
      }),
      buildFileChange({ repoId, sha, path: 'a.ts', oldPath: 'old.ts' }),
    ]);
    const [page] = await collect(streamCommits(db, { repoId }));
    expect(page).toHaveLength(1);
    expect(page?.[0]).toMatchObject({ sha, prNumber: 4, isSweep: true });
    // The unknown trailer email has no alias and is dropped.
    expect(page?.[0]?.authorPersonIds).toEqual([ada, bob].sort((a, b) => a - b));
    expect(page?.[0]?.files.map((f) => [f.path, f.oldPath, f.additions, f.fileClass])).toEqual([
      ['a.ts', 'old.ts', 10, 'source'],
      ['z.ts', null, null, 'binary'],
    ]);
  });

  test('an empty repository yields nothing', async () => {
    const repoId = await newRepo();
    expect(await collect(streamCommits(db, { repoId }))).toEqual([]);
  });
});

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

describe('commit order and renames', () => {
  test('numbers commits and renames by committed_at (a rebased commit keeps its place), skipping copies', async () => {
    const repoId = await newRepo();
    const [c1, c2, c3] = [fakeSha(1), fakeSha(2), fakeSha(3)] as [string, string, string];
    // c2 was authored first but committed (rebased) last; the order follows committed_at.
    await db
      .insert(commits)
      .values([
        buildCommit({ repoId, sha: c1, authoredAt: at(9), committedAt: at(9) }),
        buildCommit({ repoId, sha: c2, authoredAt: at(8), committedAt: at(12) }),
        buildCommit({ repoId, sha: c3, authoredAt: at(11), committedAt: at(10) }),
      ]);
    await db.insert(fileChanges).values([
      buildFileChange({ repoId, sha: c2, path: 'new.ts', oldPath: 'old.ts' }),
      // A copy: the source file is modified in the same commit.
      buildFileChange({ repoId, sha: c3, path: 'copy.ts', oldPath: 'base.ts' }),
      buildFileChange({ repoId, sha: c3, path: 'base.ts' }),
      buildFileChange({ repoId, sha: c1, path: 'old.ts' }),
    ]);
    expect([...(await getCommitOrders(db, repoId))]).toEqual([
      [c1, 1],
      [c3, 2],
      [c2, 3],
    ]);
    expect(await getRenameEvents(db, repoId)).toEqual([
      { oldPath: 'old.ts', newPath: 'new.ts', order: 3 },
    ]);
  });
});

describe('getRevertEdges', () => {
  test('keeps reverts authored after their target', async () => {
    const repoId = await newRepo();
    const [a, b, c] = [fakeSha(1), fakeSha(2), fakeSha(3)] as [string, string, string];
    await db.insert(commits).values([
      buildCommit({ repoId, sha: a, authoredAt: at(9) }),
      buildCommit({ repoId, sha: b, authoredAt: at(10), revertsSha: a }),
      // Claims to revert a later commit: clock skew or a rewritten history, ignored.
      buildCommit({ repoId, sha: c, authoredAt: at(8), revertsSha: b }),
    ]);
    expect(await getRevertEdges(db, repoId)).toEqual([{ revert: b, target: a }]);
  });
});

describe('pull request reads', () => {
  test('streamPrFiles groups files per PR across page boundaries and honors the sync bound', async () => {
    const repoId = await newRepo();
    const synced = at(12);
    await db.insert(pullRequests).values([
      buildPullRequest({ repoId, number: 1, updatedAtGh: at(9) }),
      buildPullRequest({ repoId, number: 2, updatedAtGh: at(10) }),
      buildPullRequest({ repoId, number: 3, updatedAtGh: at(13) }), // ingested after the sync
    ]);
    await db
      .insert(prFiles)
      .values([
        buildPrFile({ repoId, prNumber: 1, path: 'a.ts' }),
        buildPrFile({ repoId, prNumber: 1, path: 'b.ts' }),
        buildPrFile({ repoId, prNumber: 1, path: 'c.ts' }),
        buildPrFile({ repoId, prNumber: 2, path: 'a.ts' }),
        buildPrFile({ repoId, prNumber: 3, path: 'a.ts' }),
      ]);
    const groups = await collect(streamPrFiles(db, { repoId, syncedAt: synced, pageSize: 2 }));
    expect(groups.map((g) => [g.prNumber, g.files.map((f) => f.path)])).toEqual([
      [1, ['a.ts', 'b.ts', 'c.ts']],
      [2, ['a.ts']],
    ]);
    const all = await collect(streamPrFiles(db, { repoId, syncedAt: null, pageSize: 2 }));
    expect(all.map((g) => g.prNumber)).toEqual([1, 2, 3]);
  });

  test('getReviewPairs aggregates per reviewer and PR', async () => {
    const repoId = await newRepo();
    const author = await newPerson();
    const reviewer = await newPerson();
    await db
      .insert(pullRequests)
      .values(buildPullRequest({ repoId, number: 5, authorPersonId: author, updatedAtGh: at(9) }));
    await db.insert(prReviews).values([
      buildPrReview({
        repoId,
        prNumber: 5,
        reviewerPersonId: reviewer,
        state: 'commented',
        submittedAt: at(9, 30),
      }),
      buildPrReview({
        repoId,
        prNumber: 5,
        reviewerPersonId: reviewer,
        state: 'changes_requested',
        isSubstantive: true,
        submittedAt: at(10),
      }),
      buildPrReview({
        repoId,
        prNumber: 5,
        reviewerPersonId: reviewer,
        state: 'approved',
        submittedAt: at(11),
      }),
      buildPrReview({ repoId, prNumber: 5, reviewerPersonId: null }),
    ]);
    expect(await getReviewPairs(db, { repoId, syncedAt: at(12) })).toEqual([
      {
        reviewerId: reviewer,
        prNumber: 5,
        prAuthorId: author,
        total: 3,
        hasSubstantive: true,
        hasApproval: true,
        firstSubstantiveAt: at(10).getTime(),
        firstApprovalAt: at(11).getTime(),
      },
    ]);
    expect(await getReviewPairs(db, { repoId, syncedAt: at(8) })).toEqual([]);
  });

  test('getPrCreditEvidence reads account authors and trailer co-authors of merged PRs', async () => {
    const repoId = await newRepo();
    const accountId = 777;
    const account = await newPerson({ githubUserId: accountId });
    const trailer = await newPerson();
    await db
      .insert(personAliases)
      .values(buildPersonAlias({ repoId, personId: trailer, emailHmac: 'trailer' }));
    const landing = fakeSha(9);
    await db.insert(commits).values(buildCommit({ repoId, sha: landing }));
    await db
      .insert(commitAuthors)
      .values(buildCommitAuthor({ repoId, sha: landing, emailHmac: 'trailer', role: 'coauthor' }));
    await db
      .insert(pullRequests)
      .values(buildPullRequest({ repoId, number: 8, mergeCommitSha: landing, updatedAtGh: at(9) }));
    await db
      .insert(prCommits)
      .values({ repoId, prNumber: 8, sha: fakeSha(10), authorUserIds: [accountId, 424242] });
    const evidence = await getPrCreditEvidence(db, { repoId, syncedAt: at(12) });
    expect(evidence.commitAuthors.get(8)).toEqual([account]);
    expect(evidence.trailers.get(8)).toEqual([trailer]);
  });

  test('getPersonKinds covers aliases, PR actors and reviewers only', async () => {
    const repoId = await newRepo();
    const alias = await newPerson({ kind: 'user' });
    const bot = await newPerson({ kind: 'bot' });
    const reviewer = await newPerson({ kind: 'unlinked', githubUserId: null, unlinkedKey: 'k' });
    await newPerson();
    await db.insert(personAliases).values(buildPersonAlias({ repoId, personId: alias }));
    await db
      .insert(pullRequests)
      .values(buildPullRequest({ repoId, number: 1, authorPersonId: bot }));
    await db
      .insert(prReviews)
      .values(buildPrReview({ repoId, prNumber: 1, reviewerPersonId: reviewer }));
    const kinds = await getPersonKinds(db, repoId);
    expect([...kinds].sort((a, b) => a[0] - b[0])).toEqual(
      [
        [alias, 'user'],
        [bot, 'bot'],
        [reviewer, 'unlinked'],
      ].sort((a, b) => (a[0] as number) - (b[0] as number)),
    );
  });
});

describe('run aggregate writes', () => {
  async function newRun(): Promise<string> {
    const repoId = await newRepo();
    const [run] = await db.insert(runs).values(buildRun({ repoId })).returning();
    if (!run) throw new Error('run insert failed');
    return run.id;
  }

  test('deleteRunAggregates removes only the stage-owned rows of one run', async () => {
    const runId = await newRun();
    const otherRepo = await newRepo();
    const [other] = await db
      .insert(runs)
      .values(buildRun({ repoId: otherRepo }))
      .returning();
    const otherRun = other?.id as string;
    await writeRunPersonStats(db, runId, [rowFor(1)]);
    await writeRunPersonStats(db, otherRun, [rowFor(1)]);
    await deleteRunAggregates(db, runId);
    expect(await countRows(db, runPersonStats)).toBe(1);
  });

  test('batched writes handle more rows than fit one statement', async () => {
    const runId = await newRun();
    const rows = Array.from({ length: 2500 }, (_, i) => rowFor(i + 1));
    await writeRunPersonStats(db, runId, rows);
    expect(await countRows(db, runPersonStats)).toBe(2500);
  });

  test('COPY round-trips nasty text, jsonb and arrays exactly', async () => {
    const runId = await newRun();
    const nasty = [
      'a\tb\nc',
      '\\N',
      'caf\\351.txt',
      'back\\slash\\',
      'x\r\ny',
      '日本語/ファイル.ts',
      "quote\"s 'n' {braces}",
    ];
    await writeRunFiles(
      db,
      runId,
      nasty.map((path, i) => ({
        path,
        blobSha: fakeSha(i + 1),
        fileClass: 'source' as const,
        lineCount: i,
        byteSize: 10,
        areaId: 0,
        moduleAreaId: 0,
      })),
    );
    const stored = await db.select().from(runFiles).where(eq(runFiles.runId, runId));
    expect(stored.map((r) => r.path).sort()).toEqual([...nasty].sort());

    await writeRunPrs(db, runId, [
      {
        prNumber: 1,
        kind: 'feat',
        kindSource: 'none',
        primaryAreaId: null,
        moduleAreaIds: [3, 1, 2],
        linesEffective: 1.5,
        isReverted: false,
      },
    ]);
    // jsonb and arrays through COPY (run_areas has both): written with the copy helper directly.
    await copyRows(
      db,
      'run_feature_clusters',
      [
        'run_id',
        'id',
        'person_id',
        'area_id',
        'key',
        'name',
        'name_source',
        'pr_numbers',
        'kind_counts',
        'first_merged_at',
        'last_merged_at',
      ],
      [
        [
          runId,
          1,
          null,
          0,
          'k\t"|~',
          'Other \\ work\nhere',
          'fallback',
          [3, 1],
          { feat: 1, 'we\\ird\tkey': 2 },
          new Date('2026-01-05T10:00:00Z'),
          new Date('2026-01-06T10:00:00Z'),
        ],
      ],
    );
    const [cluster] = await db
      .select()
      .from(runFeatureClusters)
      .where(eq(runFeatureClusters.runId, runId));
    expect(cluster).toMatchObject({
      personId: null,
      key: 'k\t"|~',
      name: 'Other \\ work\nhere',
      prNumbers: [3, 1],
      kindCounts: { feat: 1, 'we\\ird\tkey': 2 },
    });
  });

  test('copyRows rejects identifiers that are not plain names and fails atomically on bad data', async () => {
    const runId = await newRun();
    await expect(copyRows(db, 'run_files; drop table x', ['a'], [])).rejects.toThrow();
    await expect(
      copyRows(db, 'run_prs', ['run_id', 'pr_number'], [[runId, 'not a number']]),
    ).rejects.toThrow();
    expect(await countRows(db, runPrs)).toBe(0);
  });

  test('weekly rows load in bulk with the person-first key', async () => {
    const runId = await newRun();
    const base = { linesAddedEffective: 1, linesDeletedEffective: 0, commits: 1, prsMerged: 0 };
    await writeRunAreaPersonWeekly(db, runId, [
      { areaId: 1, personId: 1, week: '2026-01-05', ...base },
      { areaId: 1, personId: 1, week: '2026-01-12', ...base },
      { areaId: 2, personId: 1, week: '2026-01-05', ...base, prsMerged: 2 },
    ]);
    expect(await countRows(db, runAreaPersonWeekly)).toBe(3);
    await expect(
      writeRunAreaPersonWeekly(db, runId, [
        { areaId: 1, personId: 1, week: '2026-01-05', ...base },
      ]),
    ).rejects.toThrow();
  });
});

function rowFor(personId: number) {
  const { runId: _runId, ...row } = buildRunPersonStats({ runId: 'x', personId });
  return row;
}
