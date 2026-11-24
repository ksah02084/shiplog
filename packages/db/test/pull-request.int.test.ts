import { issueWeight } from '@shiplog/core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import { getPullRequest, hasPullRequestInRun, PR_FILES_LIMIT } from '../src/read';
import { getRunInfo } from '../src/read/run-info';
import {
  commits,
  issues,
  people,
  prCommits,
  prFiles,
  prIssueLinks,
  prReviews,
  pullRequests,
  runPersonStats,
  runPrCredits,
  runPrs,
} from '../src/schema';
import {
  buildCommit,
  buildIssue,
  buildPerson,
  buildPrCommit,
  buildPrFile,
  buildPrIssueLink,
  buildPrReview,
  buildPullRequest,
  buildRunPersonStats,
  buildRunPr,
  buildRunPrCredit,
  DEMO_CURRENT_RUN_ID,
  DEMO_REPO_ID,
  DEMO_SPECIAL_DIRS,
  resetDb,
  seedDemo,
  setupTestDb,
} from '../src/testing';

// The pull request page's read (UI 4.7) on the demo seed.

let db: Db;
let personIds: number[];
const runId = DEMO_CURRENT_RUN_ID;

beforeAll(async () => {
  db = await setupTestDb();
  await resetDb(db);
  ({ personIds } = await seedDemo(db));
}, 60_000);
afterAll(async () => {
  try {
    await resetDb(db);
  } finally {
    await closeDb(db);
  }
});

const read = async (number: number) => {
  const pr = await getPullRequest(db, { runId, number });
  if (!pr) throw new Error(`no PR ${number}`);
  return pr;
};

/**
 * A merged PR of the test's own, in the run and credited to the first person, so a test can add
 * reviews, commits or issues to it without touching a PR another test reads.
 */
async function ownPr(number: number, over: Partial<typeof pullRequests.$inferInsert> = {}) {
  await db.insert(pullRequests).values(
    buildPullRequest({
      repoId: DEMO_REPO_ID,
      number,
      title: `own PR ${number}`,
      authorPersonId: personIds[0] ?? null,
      mergedByPersonId: personIds[1] ?? null,
      ...over,
    }),
  );
  await db.insert(runPrs).values(buildRunPr({ runId, prNumber: number }));
  await db
    .insert(runPrCredits)
    .values(
      buildRunPrCredit({ runId, prNumber: number, personId: personIds[0] ?? 0, role: 'author' }),
    );
}

/** A merged PR of the seed that has the given file, found in `pr_files`. */
async function prWithFile(like: string): Promise<number> {
  const [row] = await db.execute<{ pr_number: number }>(sql`
    SELECT f.pr_number::int AS pr_number FROM pr_files f
    JOIN run_prs rp ON rp.run_id = ${runId} AND rp.pr_number = f.pr_number
    WHERE f.repo_id = ${DEMO_REPO_ID} AND f.path LIKE ${like} ORDER BY f.pr_number LIMIT 1`);
  if (!row) throw new Error(`no PR with ${like}`);
  return row.pr_number;
}

describe('the PR and its people', () => {
  test('credited authors have roles, the merger is shown and is not among them', async () => {
    // A PR with a co-author: every fifth PR of a human has one.
    const [coauthored] = await db.execute<{ pr_number: number }>(sql`
      SELECT c.pr_number::int AS pr_number FROM run_pr_credits c
      JOIN pull_requests pr ON pr.repo_id = ${DEMO_REPO_ID} AND pr.number = c.pr_number
      WHERE c.run_id = ${runId} AND c.role = 'coauthor'
        AND pr.merged_by_person_id IS DISTINCT FROM pr.author_person_id
      ORDER BY c.pr_number LIMIT 1`);
    const pr = await read(coauthored?.pr_number ?? 0);
    expect(pr.state).toBe('merged');
    expect(pr.credits.map((credit) => credit.role)).toEqual(['author', 'coauthor']);
    expect(pr.credits.every((credit) => credit.person.hasPage)).toBe(true);
    expect(pr.mergedBy).not.toBeNull();
    expect(pr.credits.map((credit) => credit.person.personId)).not.toContain(pr.mergedBy?.personId);
    expect(pr.author?.personId).toBe(pr.credits[0]?.person.personId);
  });

  test('the merger of a PR is credited only when they also wrote it', async () => {
    const rows = await db.execute<{ self_merged: boolean; credited: boolean; n: number }>(sql`
      SELECT (pr.merged_by_person_id = pr.author_person_id) AS self_merged,
             EXISTS (
               SELECT 1 FROM run_pr_credits c
               WHERE c.run_id = ${runId} AND c.pr_number = pr.number
                 AND c.person_id = pr.merged_by_person_id) AS credited,
             count(*)::int AS n
      FROM pull_requests pr
      WHERE pr.repo_id = ${DEMO_REPO_ID} AND pr.state = 'merged' AND pr.merged_by_person_id IS NOT NULL
      GROUP BY 1, 2`);
    // Every merger who is not the author is not credited, and every self-merger is.
    for (const row of rows) expect(row.credited, JSON.stringify(row)).toBe(row.self_merged);
    expect(rows.some((row) => row.self_merged)).toBe(true);
    expect(rows.some((row) => !row.self_merged)).toBe(true);
  });

  test('a PR merged by its own author lists the merger among the credited authors', async () => {
    const [row] = await db.execute<{ n: number }>(sql`
      SELECT pr.number::int AS n FROM pull_requests pr
      WHERE pr.repo_id = ${DEMO_REPO_ID} AND pr.state = 'merged'
        AND pr.merged_by_person_id = pr.author_person_id
      ORDER BY pr.number LIMIT 1`);
    const pr = await read(row?.n ?? 0);
    expect(pr.mergedBy?.personId).toBe(pr.author?.personId);
    expect(pr.credits.map((credit) => credit.person.personId)).toContain(pr.mergedBy?.personId);
  });

  test('the PR body is never part of the DTO', async () => {
    const number = await prWithFile('apps/web/src/app.ts');
    const pr = await read(number);
    expect(JSON.stringify(pr)).not.toContain('BODY_SENTINEL');
    // The sentinel is in the base table, so it is the read that leaves it out.
    const [row] = await db
      .select({ body: pullRequests.bodyExcerpt })
      .from(pullRequests)
      .where(eq(pullRequests.number, number));
    expect(row?.body).toContain('BODY_SENTINEL');
  });

  test('an open PR has its author, no credits and no merger', async () => {
    const pr = await read(901);
    expect(pr).toMatchObject({
      state: 'open',
      isDraft: true,
      mergedAt: null,
      hoursToMerge: null,
      mergedBy: null,
    });
    expect(pr.credits).toEqual([]);
    expect(pr.author?.identity).toBe('margaret-h');
    const closed = await read(902);
    expect(closed).toMatchObject({ state: 'closed', isDraft: false });
    expect(closed.closedAt).not.toBeNull();
  });

  test('time to merge is the span from creation to merge', async () => {
    const pr = await read(await prWithFile('apps/web/src/app.ts'));
    expect(pr.hoursToMerge).toBeCloseTo(48, 6);
    expect(pr.kind.length).toBeGreaterThan(0);
  });

  test('a summary of another prompt version is not shown', async () => {
    const [row] = await db.execute<{ pr_number: number }>(sql`
      SELECT pr_number::int AS pr_number FROM pr_summaries WHERE repo_id = ${DEMO_REPO_ID} ORDER BY pr_number LIMIT 1`);
    await db.execute(sql`UPDATE pr_summaries SET prompt_version = 'pr-summary@0'`);
    try {
      expect((await read(row?.pr_number ?? 0)).summary).toBeNull();
    } finally {
      await db.execute(sql`UPDATE pr_summaries SET prompt_version = 'pr-summary@1'`);
    }
  });

  test('the summary comes with the PR when it exists', async () => {
    const [row] = await db.execute<{ pr_number: number }>(sql`
      SELECT pr_number::int AS pr_number FROM pr_summaries WHERE repo_id = ${DEMO_REPO_ID} ORDER BY pr_number LIMIT 1`);
    expect((await read(row?.pr_number ?? 0)).summary).toContain('Adds');
    const [none] = await db.execute<{ number: number }>(sql`
      SELECT number::int AS number FROM pull_requests pr
      WHERE repo_id = ${DEMO_REPO_ID} AND state = 'merged'
        AND NOT EXISTS (SELECT 1 FROM pr_summaries s WHERE s.repo_id = pr.repo_id AND s.pr_number = pr.number)
      ORDER BY number LIMIT 1`);
    expect((await read(none?.number ?? 0)).summary).toBeNull();
  });
});

describe('files', () => {
  test('excluded files say why, counted ones count, and the effective lines are theirs', async () => {
    const withLock = await read(await prWithFile('pnpm-lock.yaml'));
    expect(withLock.files.rows.find((file) => file.path === 'pnpm-lock.yaml')).toMatchObject({
      fileClass: 'lockfile',
      excludedReason: 'lockfile',
    });
    const withGenerated = await read(await prWithFile('packages/core/dist/%'));
    expect(
      withGenerated.files.rows.find((file) => file.path.startsWith('packages/core/dist/'))
        ?.excludedReason,
    ).toBe('generated');
    const withImage = await read(await prWithFile('docs/img/logo.png'));
    expect(withImage.files.rows.find((file) => file.path === 'docs/img/logo.png')).toMatchObject({
      excludedReason: 'binary',
      // `docs/img` is not a directory of the run: the file belongs to `docs`.
      area: { path: 'docs' },
    });
    const withOutlier = await read(await prWithFile('apps/web/src/table.ts'));
    expect(
      withOutlier.files.rows.find((file) => file.path === 'apps/web/src/table.ts'),
    ).toMatchObject({
      fileClass: 'source',
      excludedReason: 'outlier',
    });
    for (const pr of [withLock, withGenerated, withImage, withOutlier]) {
      const counted = pr.files.rows.filter((file) => file.excludedReason === null);
      expect(pr.linesEffective).toBe(
        counted.reduce((total, file) => total + file.additions + file.deletions, 0),
      );
      expect(pr.files.countedTotal).toBe(counted.length);
      expect(pr.files.excludedTotal).toBe(pr.files.total - counted.length);
      expect(Object.values(pr.files.excludedByReason).reduce((a, b) => a + b, 0)).toBe(
        pr.files.excludedTotal,
      );
    }
  });

  test('each file links to the deepest directory the run has, awkward names included', async () => {
    const number = await prWithFile(`${DEMO_SPECIAL_DIRS.at(-1)?.replaceAll('\\', '\\\\')}/%`);
    const pr = await read(number);
    const escaped = pr.files.rows.find((file) => file.path.startsWith('docs/caf\\351/'));
    expect(escaped?.area.path).toBe('docs/caf\\351');
    // The module list names the modules the PR touched, the biggest first.
    expect(pr.areas.length).toBeGreaterThan(0);
    expect(pr.areas.filter((area) => area.isPrimary)).toHaveLength(1);
    expect(pr.areas[0]?.isPrimary).toBe(true);
  });

  test('a PR with many files lists the biggest and says how many there are', async () => {
    const number = 8801;
    await db
      .insert(pullRequests)
      .values(buildPullRequest({ repoId: DEMO_REPO_ID, number, title: 'many files' }));
    await db.insert(runPrs).values(buildRunPr({ runId, prNumber: number }));
    const files = Array.from({ length: PR_FILES_LIMIT + 50 }, (_, index) =>
      buildPrFile({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        path: `apps/web/src/gen/part-${index}.ts`,
        additions: index + 1,
        deletions: 0,
      }),
    );
    for (let at = 0; at < files.length; at += 500)
      await db.insert(prFiles).values(files.slice(at, at + 500));
    const pr = await read(number);
    expect(pr.files.total).toBe(PR_FILES_LIMIT + 50);
    expect(pr.files.rows).toHaveLength(PR_FILES_LIMIT);
    // Biggest changes first.
    expect(pr.files.rows[0]?.additions).toBe(PR_FILES_LIMIT + 50);
    // The directory `apps/web/src/gen` is gone: files fall back to `apps/web/src`.
    expect(pr.files.rows[0]?.area.path).toBe('apps/web/src');
  });
});

describe('file classification against the stored figure', () => {
  test('the counted lines of the files equal the stored effective lines for a seeded PR, and differ when the stored figure is another', async () => {
    const seeded = await read(await prWithFile('pnpm-lock.yaml'));
    expect(seeded.files.countedLines).toBe(seeded.linesEffective);

    const number = 9205;
    await ownPr(number);
    await db.insert(prFiles).values([
      buildPrFile({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        path: 'apps/web/src/a.ts',
        additions: 10,
        deletions: 2,
      }),
      buildPrFile({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        path: 'pnpm-lock.yaml',
        additions: 500,
        deletions: 100,
      }),
    ]);
    // `buildRunPr` stores some other figure: the run counted lines the files no longer add up to.
    const pr = await read(number);
    expect(pr.files.countedLines).toBe(12);
    expect(pr.linesEffective).not.toBe(12);
  });
});

describe('reviews', () => {
  test('substantive reviews, approvals and the first responder are marked', async () => {
    const [row] = await db.execute<{ pr_number: number }>(sql`
      SELECT r.pr_number::int AS pr_number FROM pr_reviews r
      JOIN run_prs rp ON rp.run_id = ${runId} AND rp.pr_number = r.pr_number
      WHERE r.repo_id = ${DEMO_REPO_ID} AND r.is_substantive
        AND EXISTS (SELECT 1 FROM pr_reviews a WHERE a.repo_id = r.repo_id AND a.pr_number = r.pr_number AND a.state = 'approved')
      ORDER BY r.pr_number LIMIT 1`);
    const pr = await read(row?.pr_number ?? 0);
    expect(pr.reviews.total).toBe(pr.reviews.rows.length);
    expect(pr.reviews.rows.some((review) => review.substantive)).toBe(true);
    expect(
      pr.reviews.rows.some((review) => review.state === 'approved' && !review.substantive),
    ).toBe(true);
    expect(pr.reviews.rows.filter((review) => review.firstResponder)).toHaveLength(1);
    const times = pr.reviews.rows.map((review) => review.submittedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(pr.reviews.rows.every((review) => review.counted)).toBe(true);
  });

  test('a bot’s review and the author’s own review are not counted', async () => {
    const number = 9201;
    await ownPr(number);
    const pr = await read(number);
    const botId =
      (
        await db.select({ id: people.id }).from(people).where(eq(people.login, 'dependabot[bot]'))
      )[0]?.id ?? 0;
    await db.insert(prReviews).values([
      buildPrReview({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        reviewerPersonId: botId,
        state: 'commented',
        isSubstantive: false,
      }),
      buildPrReview({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        reviewerPersonId: pr.author?.personId ?? 0,
        state: 'commented',
        isSubstantive: true,
        submittedAt: new Date('2026-01-02T00:00:00Z'),
      }),
    ]);
    const after = await read(number);
    const bot = after.reviews.rows.find((review) => review.reviewer?.isBot);
    const own = after.reviews.rows.find(
      (review) => review.reviewer?.personId === after.author?.personId,
    );
    expect(bot?.counted).toBe(false);
    expect(own?.counted).toBe(false);
  });

  test('a review submitted after the run’s sync belongs to a newer run', async () => {
    const number = 9202;
    await ownPr(number);
    const before = (await read(number)).reviews.total;
    const info = await getRunInfo(db, runId);
    await db.insert(prReviews).values(
      buildPrReview({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        reviewerPersonId: personIds[2] ?? null,
        submittedAt: new Date((info?.githubSyncedAt?.getTime() ?? 0) + 3_600_000),
      }),
    );
    expect((await read(number)).reviews.total).toBe(before);
  });
});

describe('linked issues', () => {
  test('a closed issue counts with its engagement weight; an open one is listed but not counted', async () => {
    const [closing] = await db.execute<{ pr_number: number; issue_number: number }>(sql`
      SELECT l.pr_number::int AS pr_number, l.issue_number::int AS issue_number
      FROM pr_issue_links l JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
      WHERE l.repo_id = ${DEMO_REPO_ID} AND i.state = 'closed' ORDER BY l.pr_number LIMIT 1`);
    const pr = await read(closing?.pr_number ?? 0);
    const issue = pr.issues.find((row) => row.number === closing?.issue_number);
    const [stored] = await db
      .select()
      .from(issues)
      .where(eq(issues.number, closing?.issue_number ?? 0));
    expect(issue).toMatchObject({ counted: true, state: 'closed' });
    expect(issue?.weight).toBeCloseTo(
      issueWeight({
        commentCount: stored?.commentCount ?? 0,
        reactionCount: stored?.reactionCount ?? 0,
        participantCount: stored?.participantCount ?? 0,
      }),
      9,
    );
    expect(issue?.weight).toBeGreaterThanOrEqual(1);
    expect(issue?.weight).toBeLessThanOrEqual(5);

    const [open] = await db.execute<{ pr_number: number }>(sql`
      SELECT l.pr_number::int AS pr_number FROM pr_issue_links l
      JOIN issues i ON i.repo_id = l.repo_id AND i.number = l.issue_number
      WHERE l.repo_id = ${DEMO_REPO_ID} AND i.state = 'open' ORDER BY l.pr_number LIMIT 1`);
    const withOpen = await read(open?.pr_number ?? 0);
    expect(withOpen.issues[0]).toMatchObject({ counted: false, state: 'open' });
    expect(withOpen.issues[0]?.weight).toBeGreaterThan(1);
  });

  test('an issue closed for another reason, too early, or after the sync is not counted; a missing issue is unavailable', async () => {
    const number = 8802;
    await db.insert(pullRequests).values(
      buildPullRequest({
        repoId: DEMO_REPO_ID,
        number,
        title: 'issue cases',
        mergedAt: new Date('2026-02-10T00:00:00Z'),
      }),
    );
    await db.insert(runPrs).values(buildRunPr({ runId, prNumber: number }));
    const info = await getRunInfo(db, runId);
    const base = {
      repoId: DEMO_REPO_ID,
      state: 'closed',
      stateReason: 'completed',
      commentCount: 3,
      reactionCount: 1,
      participantCount: 2,
    };
    await db.insert(issues).values([
      buildIssue({
        ...base,
        number: 8810,
        title: 'not planned',
        stateReason: 'not_planned',
        closedAt: new Date('2026-02-10T01:00:00Z'),
      }),
      buildIssue({
        ...base,
        number: 8811,
        title: 'closed long before',
        closedAt: new Date('2026-01-01T00:00:00Z'),
      }),
      buildIssue({
        ...base,
        number: 8812,
        title: 'closed after the sync',
        closedAt: new Date((info?.githubSyncedAt?.getTime() ?? 0) + 3_600_000),
      }),
      buildIssue({
        ...base,
        number: 8813,
        title: 'closed with the PR',
        closedAt: new Date('2026-02-10T02:00:00Z'),
      }),
    ]);
    await db
      .insert(prIssueLinks)
      .values(
        [8810, 8811, 8812, 8813, 8814].map((issueNumber) =>
          buildPrIssueLink({ repoId: DEMO_REPO_ID, prNumber: number, issueNumber }),
        ),
      );
    const pr = await read(number);
    expect(pr.issues.map((issue) => [issue.number, issue.counted, issue.state])).toEqual([
      [8810, false, 'closed'],
      [8811, false, 'closed'],
      [8812, false, 'open'],
      [8813, true, 'closed'],
      [8814, false, 'unknown'],
    ]);
    expect(pr.issues[4]).toMatchObject({ title: null, weight: null });
  });
});

describe('landing commits', () => {
  test('lists the commits with their subject lines', async () => {
    const pr = await read(await prWithFile('apps/web/src/app.ts'));
    expect(pr.commits.total).toBeGreaterThanOrEqual(1);
    expect(pr.commits.rows[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(pr.commits.rows.map((commit) => commit.headline)).toContain(pr.title);
  });

  test('come oldest first when the commit is known, whatever their SHAs', async () => {
    const number = 9203;
    await ownPr(number);
    // SHAs in the opposite order of the commit dates.
    const shas = ['c'.repeat(40), 'b'.repeat(40), 'a'.repeat(40)];
    const dates = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z'];
    await db.insert(commits).values(
      shas.map((sha, index) =>
        buildCommit({
          repoId: DEMO_REPO_ID,
          sha,
          committedAt: new Date(dates[index] ?? ''),
          ingestedRunId: runId,
        }),
      ),
    );
    await db.insert(prCommits).values(
      [...shas].reverse().map((sha, index) =>
        buildPrCommit({
          repoId: DEMO_REPO_ID,
          prNumber: number,
          sha,
          messageHeadline: `commit ${index}`,
        }),
      ),
    );
    // A commit the table does not know sorts after the known ones.
    await db.insert(prCommits).values(
      buildPrCommit({
        repoId: DEMO_REPO_ID,
        prNumber: number,
        sha: '0'.repeat(40),
        messageHeadline: 'unknown',
      }),
    );
    const pr = await read(number);
    expect(pr.commits.rows.map((commit) => commit.sha)).toEqual([...shas, '0'.repeat(40)]);
    expect(pr.commits.total).toBe(4);
  });
});

describe('run scoping and addresses', () => {
  test('a PR that is in no run, or was merged after the sync, is not found', async () => {
    const info = await getRunInfo(db, runId);
    const synced = info?.githubSyncedAt as Date;
    // In the base tables only: a newer run ingested it.
    await db
      .insert(pullRequests)
      .values(buildPullRequest({ repoId: DEMO_REPO_ID, number: 9001, title: 'newer run' }));
    // In the run, but merged after the run's sync started.
    await db.insert(pullRequests).values(
      buildPullRequest({
        repoId: DEMO_REPO_ID,
        number: 9002,
        title: 'too new',
        mergedAt: new Date(synced.getTime() + 3_600_000),
      }),
    );
    await db.insert(runPrs).values(buildRunPr({ runId, prNumber: 9002 }));
    for (const number of [9001, 9002, 123456, 0, -1, 1.5, 2 ** 40]) {
      expect(await getPullRequest(db, { runId, number }), String(number)).toBeNull();
    }
    expect(
      await hasPullRequestInRun(
        db,
        { ...(info as NonNullable<typeof info>), repoId: DEMO_REPO_ID },
        9002,
      ),
    ).toBe(false);
    expect(
      await hasPullRequestInRun(
        db,
        { ...(info as NonNullable<typeof info>), repoId: DEMO_REPO_ID },
        901,
      ),
    ).toBe(true);
  });

  test('the merger has a link only when the run has a page for them', async () => {
    const [merger] = await db
      .insert(people)
      .values(
        buildPerson({
          kind: 'user',
          login: 'merger-only',
          displayName: 'Merger Only',
          githubUserId: 940_001,
        }),
      )
      .returning({ id: people.id });
    const number = 9204;
    await ownPr(number, { mergedByPersonId: merger?.id ?? null });
    // A merger the run has no profile for: no link.
    expect((await read(number)).mergedBy).toMatchObject({
      displayName: 'Merger Only',
      hasPage: false,
    });
    // With activity in the run they have a page.
    await db
      .insert(runPersonStats)
      .values(buildRunPersonStats({ runId, personId: merger?.id ?? 0, isBot: false }));
    expect((await read(number)).mergedBy?.hasPage).toBe(true);
    await db.delete(runPersonStats).where(eq(runPersonStats.personId, merger?.id ?? 0));
    expect((await read(number)).mergedBy?.hasPage).toBe(false);
  });

  test('credits of a PR whose author has no account are empty, not an error', async () => {
    const number = 8803;
    await db
      .insert(pullRequests)
      .values(
        buildPullRequest({ repoId: DEMO_REPO_ID, number, title: 'ghost', authorPersonId: null }),
      );
    await db.insert(runPrs).values(buildRunPr({ runId, prNumber: number }));
    const pr = await read(number);
    expect(pr.credits).toEqual([]);
    expect(pr.author).toBeNull();
  });
});
