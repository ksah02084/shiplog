import type { CommitFacts } from '@shiplog/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  commitAuthors,
  commits,
  fileChanges,
  issues,
  people,
  prCommits,
  prFiles,
  prIssueLinks,
  prReviews,
  pullRequests,
  repoNames,
  repos,
} from '../src/schema';
import { buildPerson, buildRepo, fakeSha, resetDb, setupTestDb } from '../src/testing';
import { getBlobStats, getEtag, getPrsNeedingDetails } from '../src/worker';
import {
  type IssueFacts,
  linkCommitsToPrs,
  linkRevertedCommits,
  markFirstParent,
  type PullRequestFacts,
  sweepStaleCommits,
  upsertGithubActors,
  upsertRepo,
  writeBlobStats,
  writeCommitBatch,
  writeEtag,
  writeIssues,
  writePrDetails,
  writePullRequests,
} from '../src/write';
import { countRows } from './test-db';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const NOW = new Date('2026-03-01T12:00:00.000Z');
const RUN_A = '00000000-0000-7000-8000-00000000000a';
const RUN_B = '00000000-0000-7000-8000-00000000000b';

async function newRepo(): Promise<number> {
  const [repo] = await db.insert(repos).values(buildRepo()).returning();
  if (!repo) throw new Error('repo insert failed');
  return repo.id;
}

function commit(n: number, over: Partial<CommitFacts> = {}): CommitFacts {
  return {
    sha: fakeSha(n),
    authorEmailHmac: 'author-hmac',
    authorName: 'Ada',
    committerEmailHmac: 'committer-hmac',
    authoredAt: new Date(NOW.getTime() - n * 3_600_000),
    committedAt: NOW,
    subject: `feat: thing ${n}`,
    convType: 'feat',
    convScope: null,
    filesChanged: 1,
    additionsRaw: 3,
    deletionsRaw: 1,
    isSweep: false,
    sweepReason: null,
    authors: [
      { emailHmac: 'author-hmac', role: 'author', name: 'Ada' },
      { emailHmac: `co-${n}`, role: 'coauthor', name: 'Bob' },
    ],
    files: [
      {
        path: 'src/a.ts',
        oldPath: null,
        additions: 3,
        deletions: 1,
        fileClass: 'source',
        isOutlier: false,
      },
    ],
    ...over,
  };
}

const batch = (repoId: number, runId: string, list: CommitFacts[]) =>
  writeCommitBatch(db, { repoId, runId, classifierVersion: 1, commits: list });

describe('commit facts', () => {
  test('writes commits with authors and file changes, and a rewrite replaces children', async () => {
    const repoId = await newRepo();
    await batch(repoId, RUN_A, [commit(1), commit(2)]);
    expect(await countRows(db, commits)).toBe(2);
    expect(await countRows(db, commitAuthors)).toBe(4);
    expect(await countRows(db, fileChanges)).toBe(2);

    // Same commits again with different children: nothing is duplicated, children are replaced.
    await batch(repoId, RUN_B, [
      commit(1, {
        authors: [{ emailHmac: 'author-hmac', role: 'author', name: 'Ada' }],
        files: [],
        subject: 'fix: changed',
      }),
      commit(2),
    ]);
    expect(await countRows(db, commits)).toBe(2);
    expect(await countRows(db, commitAuthors)).toBe(3);
    expect(await countRows(db, fileChanges)).toBe(1);
    const [row] = await db
      .select()
      .from(commits)
      .where(eq(commits.sha, fakeSha(1)));
    expect(row).toMatchObject({
      subject: 'fix: changed',
      ingestedRunId: RUN_B,
      isFirstParent: false,
    });
  });

  test('sweeps commits no scan of the run touched, with their children', async () => {
    const repoId = await newRepo();
    await batch(repoId, RUN_A, [commit(1), commit(2), commit(3)]);
    await batch(repoId, RUN_B, [commit(2), commit(3)]);
    expect(await sweepStaleCommits(db, { repoId, runId: RUN_B })).toBe(1);
    expect((await db.select({ sha: commits.sha }).from(commits)).map((r) => r.sha).sort()).toEqual([
      fakeSha(2),
      fakeSha(3),
    ]);
    expect(await countRows(db, fileChanges)).toBe(2);
  });

  test('handles batches larger than one statement', async () => {
    const repoId = await newRepo();
    const many = Array.from({ length: 1500 }, (_, i) => commit(i + 1));
    await batch(repoId, RUN_A, many);
    expect(await countRows(db, commits)).toBe(1500);
    expect(await countRows(db, commitAuthors)).toBe(3000);
  });

  test('marks the first-parent chain', async () => {
    const repoId = await newRepo();
    await batch(repoId, RUN_A, [commit(1), commit(2)]);
    await markFirstParent(db, { repoId, shas: [fakeSha(2), fakeSha(99)] });
    const rows = await db.select({ sha: commits.sha, fp: commits.isFirstParent }).from(commits);
    expect(Object.fromEntries(rows.map((r) => [r.sha, r.fp]))).toEqual({
      [fakeSha(1)]: false,
      [fakeSha(2)]: true,
    });
  });

  test('links reverts by full or abbreviated sha, skipping unknown and ambiguous targets', async () => {
    const repoId = await newRepo();
    // fakeSha(255) = 00..00ff; fakeSha(256) = 00..0100: both share the 38-zero prefix, so a
    // 10-char prefix of zeros is ambiguous.
    await batch(repoId, RUN_A, [commit(1), commit(2), commit(255), commit(256), commit(5)]);
    await linkRevertedCommits(db, {
      repoId,
      reverts: new Map([
        [fakeSha(2), [fakeSha(1)]],
        [fakeSha(5), [fakeSha(255).slice(0, 10), fakeSha(256)]],
        [fakeSha(255), [fakeSha(999)]],
      ]),
    });
    const rows = await db.select({ sha: commits.sha, reverts: commits.revertsSha }).from(commits);
    const reverts = Object.fromEntries(rows.map((r) => [r.sha, r.reverts]));
    expect(reverts[fakeSha(2)]).toBe(fakeSha(1));
    // The ambiguous prefix is skipped and the next name in the message wins.
    expect(reverts[fakeSha(5)]).toBe(fakeSha(256));
    expect(reverts[fakeSha(255)]).toBeNull();
  });

  test('caches blob stats and keeps existing rows', async () => {
    const repoId = await newRepo();
    const blob = {
      blobSha: fakeSha(1),
      lineCount: 3,
      byteSize: 10,
      isBinary: false,
      hasGeneratedMarker: true,
    };
    await writeBlobStats(db, { repoId, blobs: [blob] });
    await writeBlobStats(db, { repoId, blobs: [{ ...blob, lineCount: 99 }] });
    const found = await getBlobStats(db, repoId, [fakeSha(1), fakeSha(2)]);
    expect([...found.keys()]).toEqual([fakeSha(1)]);
    expect(found.get(fakeSha(1))?.lineCount).toBe(3);
  });
});

function pr(number: number, over: Partial<PullRequestFacts> = {}): PullRequestFacts {
  return {
    number,
    ghId: 9000 + number,
    nodeId: `PR_${number}`,
    title: `PR ${number}`,
    bodyExcerpt: null,
    state: 'merged',
    isDraft: false,
    authorPersonId: null,
    mergedByPersonId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAtGh: new Date('2026-01-02T00:00:00Z'),
    mergedAt: new Date('2026-01-02T00:00:00Z'),
    closedAt: new Date('2026-01-02T00:00:00Z'),
    mergeCommitSha: null,
    baseRef: 'main',
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    labels: [],
    convType: null,
    convScope: null,
    firstResponseAt: null,
    firstResponderPersonId: null,
    reviews: [],
    closingIssueNumbers: [],
    ...over,
  };
}

describe('GitHub facts', () => {
  test('rewrites a PR with its reviews and issue links without duplicates', async () => {
    const repoId = await newRepo();
    const review = {
      ghId: 77,
      reviewerPersonId: null,
      state: 'approved',
      submittedAt: NOW,
      inlineCommentCount: 0,
      bodyLength: 0,
      isSubstantive: false,
    } as const;
    const first = pr(1, { reviews: [review], closingIssueNumbers: [5, 5, 6], title: 'a\u0000b' });
    await writePullRequests(db, { repoId, prs: [first] });
    await writePullRequests(db, { repoId, prs: [first] });
    expect(await countRows(db, pullRequests)).toBe(1);
    expect(await countRows(db, prReviews)).toBe(1);
    expect(await countRows(db, prIssueLinks)).toBe(2);
    expect((await db.select().from(pullRequests))[0]?.title).toBe('ab');

    await writePullRequests(db, {
      repoId,
      prs: [pr(1, { title: 'renamed', closingIssueNumbers: [] })],
    });
    expect(await countRows(db, prReviews)).toBe(0);
    expect(await countRows(db, prIssueLinks)).toBe(0);
  });

  test('replaces PR details and only asks again for PRs updated since', async () => {
    const repoId = await newRepo();
    await writePullRequests(db, {
      repoId,
      prs: [pr(1), pr(2), pr(3, { state: 'open', mergedAt: null })],
    });
    const page = () => getPrsNeedingDetails(db, { repoId, afterNumber: 0, limit: 10 });
    expect((await page()).map((p) => p.number)).toEqual([1, 2]);
    expect(await getPrsNeedingDetails(db, { repoId, afterNumber: 1, limit: 10 })).toEqual([
      { number: 2, nodeId: 'PR_2' },
    ]);

    const details = (n: number) => ({
      number: n,
      files: [
        { path: 'a.ts', additions: 1, deletions: 0 },
        { path: 'a.ts', additions: 2, deletions: 0 },
      ],
      commits: [{ sha: fakeSha(n), authorUserIds: [7], messageHeadline: 'x' }],
    });
    await writePrDetails(db, { repoId, fetchedAt: NOW, details: [details(1), details(2)] });
    await writePrDetails(db, { repoId, fetchedAt: NOW, details: [details(1)] });
    expect(await countRows(db, prFiles)).toBe(2);
    expect(await countRows(db, prCommits)).toBe(2);
    expect(await page()).toEqual([]);

    await writePullRequests(db, {
      repoId,
      prs: [pr(2, { updatedAtGh: new Date(NOW.getTime() + 1000) })],
    });
    expect((await page()).map((p) => p.number)).toEqual([2]);
  });

  test('links commits to PRs by merge commit, PR commit and subject suffix, in that order', async () => {
    const repoId = await newRepo();
    await batch(repoId, RUN_A, [
      commit(1, { subject: 'feat: squashed (#10)' }),
      commit(2, { subject: 'wip on branch' }),
      commit(3, { subject: 'fix: lands as suffix only (#12)' }),
      commit(4, { subject: 'mentions an open PR (#13)' }),
      commit(5, { subject: 'no link at all' }),
      commit(6, { subject: 'suffix says 10 but merge commit says 11 (#10)' }),
    ]);
    await writePullRequests(db, {
      repoId,
      prs: [
        pr(10),
        pr(11, { mergeCommitSha: fakeSha(6) }),
        pr(12),
        pr(13, { state: 'open', mergedAt: null }),
      ],
    });
    await writePrDetails(db, {
      repoId,
      fetchedAt: NOW,
      details: [
        {
          number: 10,
          files: [],
          commits: [{ sha: fakeSha(2), authorUserIds: [], messageHeadline: null }],
        },
      ],
    });

    expect(await linkCommitsToPrs(db, repoId)).toBe(4);
    const rows = await db.select({ sha: commits.sha, pr: commits.prNumber }).from(commits);
    const linked = Object.fromEntries(rows.map((r) => [r.sha, r.pr]));
    expect(linked).toEqual({
      [fakeSha(1)]: 10,
      [fakeSha(2)]: 10,
      [fakeSha(3)]: 12,
      [fakeSha(4)]: null,
      [fakeSha(5)]: null,
      [fakeSha(6)]: 11,
    });
    // Rebuilt from scratch: running again, or after a PR disappears, leaves no stale link.
    expect(await linkCommitsToPrs(db, repoId)).toBe(4);
    await db
      .delete(pullRequests)
      .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, 12)));
    expect(await linkCommitsToPrs(db, repoId)).toBe(3);
  });

  test('upserts issues', async () => {
    const repoId = await newRepo();
    const issue = {
      number: 5,
      ghId: 500,
      title: 'bug',
      authorPersonId: null,
      state: 'open',
      stateReason: null,
      createdAt: NOW,
      closedAt: null,
      updatedAtGh: NOW,
      commentCount: 1,
      reactionCount: 2,
      participantCount: 3,
      labels: ['bug'],
    } satisfies IssueFacts;
    await writeIssues(db, { repoId, issues: [issue] });
    await writeIssues(db, {
      repoId,
      issues: [{ ...issue, state: 'closed', stateReason: 'completed' }],
    });
    const rows = await db.select().from(issues);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'closed', stateReason: 'completed', commentCount: 1 });
  });

  test('stores and reads conditional-request validators', async () => {
    expect(await getEtag(db, 'get /x')).toBeNull();
    await writeEtag(db, {
      key: 'get /x',
      entry: { etag: 'a', lastModified: null, body: { n: 1 } },
      now: NOW,
    });
    await writeEtag(db, {
      key: 'get /x',
      entry: { etag: 'b', lastModified: 'm', body: { n: 2 } },
      now: NOW,
    });
    expect(await getEtag(db, 'get /x')).toEqual({ etag: 'b', lastModified: 'm', body: { n: 2 } });
  });
});

describe('upsertGithubActors', () => {
  test('creates people by GitHub id, refreshes profiles and keeps bots as bots', async () => {
    const ids = await upsertGithubActors(db, {
      now: NOW,
      actors: [
        { id: 1, login: 'ada', isBot: false, name: 'Ada Lovelace', avatarUrl: 'https://a/1' },
        { id: 2, login: 'dependabot[bot]', isBot: true, name: null, avatarUrl: null },
        { id: 1, login: 'ada', isBot: false, name: 'Ada Lovelace', avatarUrl: 'https://a/1' },
      ],
    });
    expect([...ids.keys()].sort()).toEqual([1, 2]);

    // A renamed account with a new avatar is refreshed; another account takes the old login.
    await upsertGithubActors(db, {
      now: new Date(NOW.getTime() + 1000),
      actors: [
        { id: 1, login: 'ada-l', isBot: false, name: 'Ada L.', avatarUrl: 'https://a/2' },
        { id: 3, login: 'ada', isBot: false, name: null, avatarUrl: null },
      ],
    });
    const rows = await db.select().from(people).orderBy(people.githubUserId);
    expect(rows.map((r) => [r.githubUserId, r.kind, r.login, r.displayName, r.avatarUrl])).toEqual([
      [1, 'user', 'ada-l', 'Ada L.', 'https://a/2'],
      [2, 'bot', 'dependabot[bot]', 'dependabot[bot]', null],
      [3, 'user', 'ada', 'ada', null],
    ]);
    expect(await upsertGithubActors(db, { actors: [], now: NOW })).toEqual(new Map());
  });

  test('does not disturb an existing unlinked person', async () => {
    await db
      .insert(people)
      .values(buildPerson({ kind: 'unlinked', githubUserId: null, login: null, unlinkedKey: 'k' }));
    await upsertGithubActors(db, {
      now: NOW,
      actors: [{ id: 5, login: 'eve', isBot: false, name: null, avatarUrl: null }],
    });
    expect(await countRows(db, people)).toBe(2);
  });
});

describe('upsertRepo', () => {
  const meta = {
    id: 42,
    nodeId: 'R_42',
    owner: 'Acme',
    name: 'Widgets',
    defaultBranch: 'main',
    isPrivate: false,
    isFork: false,
    isArchived: false,
    description: null,
    sizeKb: 10,
    primaryLanguage: null,
    createdAt: new Date('2020-01-01T00:00:00Z'),
    pushedAt: null,
  };

  test('records canonical and requested names, and a rename updates the canonical row', async () => {
    await upsertRepo(db, { meta, requested: { owner: 'acme', name: 'old-name' }, now: NOW });
    await upsertRepo(db, {
      meta: { ...meta, name: 'Gadgets' },
      requested: { owner: 'acme', name: 'gadgets' },
      now: NOW,
    });
    const [repo] = await db.select().from(repos).where(eq(repos.id, 42));
    expect(repo).toMatchObject({ name: 'Gadgets', nameLower: 'gadgets' });
    const names = await db.select().from(repoNames);
    expect(names.map((n) => n.nameLower).sort()).toEqual(['gadgets', 'old-name', 'widgets']);
    expect(names.every((n) => n.repoId === 42)).toBe(true);
  });

  test('takes over a name still held by an older repository row', async () => {
    await upsertRepo(db, { meta, requested: meta, now: NOW });
    await upsertRepo(db, { meta: { ...meta, id: 43, nodeId: 'R_43' }, requested: meta, now: NOW });
    expect(await countRows(db, repos)).toBe(2);
    const [name] = await db.select().from(repoNames).where(eq(repoNames.nameLower, 'widgets'));
    expect(name?.repoId).toBe(43);
    const [old] = await db.select().from(repos).where(eq(repos.id, 42));
    expect(old?.name).toBe('Widgets~42');
  });
});
