import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  AREA_OWNERS_LIMIT,
  AREA_PRS_PAGE_SIZE,
  AREA_SORTS,
  type AreaDetail,
  defaultAreaSortDir,
  getArea,
  hasAreaInRun,
} from '../src/read';
import {
  people,
  prFiles,
  pullRequests,
  runAreaPersonStats,
  runAreas,
  runPersonStats,
  runPrCredits,
  runPrs,
  runs,
} from '../src/schema';
import {
  buildPerson,
  buildPrFile,
  buildPullRequest,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunPersonStats,
  buildRunPr,
  buildRunPrCredit,
  DEMO_CURRENT_RUN_ID,
  DEMO_PREVIOUS_RUN_ID,
  DEMO_REPO_ID,
  DEMO_SPECIAL_DIRS,
  resetDb,
  seedDemo,
  setupTestDb,
} from '../src/testing';

// The area page's read (UI 4.6) on the demo seed: addresses, ownership sums, module figures,
// weekly fallbacks, the PR list (prefix match, escaping, range, pagination) and run scoping.

let db: Db;
let personIds: number[];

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

const runId = DEMO_CURRENT_RUN_ID;
const read = async (path: string, over: Partial<Parameters<typeof getArea>[1]> = {}) => {
  const detail = await getArea(db, { runId, path, range: 'all', metric: 'prs', ...over });
  if (!detail) throw new Error(`no area ${path}`);
  return detail;
};

/** All merged PRs that touch a directory, by an independent query on `pr_files`. */
async function prsTouching(path: string, range?: { from: string; to: string }): Promise<number[]> {
  const rows = await db.execute<{ number: number }>(sql`
    SELECT DISTINCT pr.number::int AS number
    FROM pull_requests pr
    JOIN run_prs rp ON rp.run_id = ${runId} AND rp.pr_number = pr.number
    WHERE pr.repo_id = ${DEMO_REPO_ID} AND pr.state = 'merged'
      AND pr.merged_at <= (SELECT github_synced_at FROM runs WHERE id = ${runId})
      AND (${path} = '' OR EXISTS (
        SELECT 1 FROM pr_files f
        WHERE f.repo_id = pr.repo_id AND f.pr_number = pr.number
          AND left(f.path, length(${path}) + 1) = ${path} || '/'))
      ${range ? sql`AND pr.merged_at >= ${range.from}::timestamptz AND pr.merged_at < ${range.to}::timestamptz` : sql``}
      AND EXISTS (
        SELECT 1 FROM run_pr_credits cr JOIN run_person_stats s
          ON s.run_id = cr.run_id AND s.person_id = cr.person_id AND NOT s.is_bot
        WHERE cr.run_id = rp.run_id AND cr.pr_number = rp.pr_number)
    ORDER BY 1`);
  return rows.map((row) => row.number);
}

describe('addresses', () => {
  test('the root and every directory of the tree resolve; breadcrumbs link each ancestor', async () => {
    const root = await read('');
    expect(root.area).toMatchObject({ isRoot: true, depth: 0, name: 'shiplog-demo' });
    expect(root.breadcrumbs).toEqual([{ path: '', name: 'shiplog-demo' }]);

    const deep = await read('apps/web/src');
    expect(deep.breadcrumbs.map((crumb) => crumb.path)).toEqual([
      '',
      'apps',
      'apps/web',
      'apps/web/src',
    ]);
    // Every ancestor resolves as an area of its own.
    for (const crumb of deep.breadcrumbs) {
      expect(await hasAreaInRun(db, runId, crumb.path)).toBe(true);
    }
  });

  test('names with spaces, unicode, #, %, dots, lookalike escapes and escaped bytes resolve', async () => {
    for (const path of DEMO_SPECIAL_DIRS) {
      const detail = await read(path);
      expect(detail.area.path).toBe(path);
      expect(detail.breadcrumbs.map((crumb) => crumb.path)).toEqual(['', 'docs', path]);
      expect(await hasAreaInRun(db, runId, path)).toBe(true);
    }
  });

  test('anything that is not a directory of the run is null, and never an error', async () => {
    for (const path of [
      'docs/nope',
      'docs/100',
      'docs/Release',
      'apps/web/',
      '/apps',
      'apps//web',
      'docs/café',
      'a'.repeat(5000),
      'docs/nul\u0000byte',
      "docs/'; drop table run_areas; --",
    ]) {
      expect(await getArea(db, { runId, path, range: 'all', metric: 'prs' }), path).toBeNull();
      expect(await hasAreaInRun(db, runId, path), path).toBe(false);
    }
  });

  test('an unknown or unfinished run has no areas', async () => {
    expect(
      await getArea(db, {
        runId: '01900000-0000-7000-8000-00000000ffff',
        path: '',
        range: 'all',
        metric: 'prs',
      }),
    ).toBeNull();
  });
});

describe('ownership', () => {
  /** The three sums of one table add up to the attributed lines of the area row. */
  function listed(detail: AreaDetail): number {
    const { ownership } = detail;
    return (
      ownership.owners.reduce((total, owner) => total + owner.survivingLines, 0) +
      (ownership.otherPeople?.lines ?? 0) +
      (ownership.bots?.lines ?? 0)
    );
  }

  test.each([
    '',
    'apps',
    'apps/web',
    'apps/web/src',
    'apps/web/widgets',
    'packages',
    'packages/core',
    'packages/core/src',
    'packages/legacy',
  ])('the owners table of %j sums to the area’s attributed lines', async (path) => {
    const detail = await read(path);
    const [row] = await db
      .select({ attributed: runAreas.survivingAttributedLines, lines: runAreas.ownershipLines })
      .from(runAreas)
      .where(and(eq(runAreas.runId, runId), eq(runAreas.path, path)));
    expect(detail.ownership.attributedLines).toBeCloseTo(row?.attributed ?? -1, 6);
    expect(listed(detail)).toBeCloseTo(detail.ownership.attributedLines, 6);
    expect(detail.ownership.totalLines).toBe(row?.lines);
    expect(detail.ownership.unattributedLines).toBeCloseTo(
      Math.max(0, detail.ownership.totalLines - detail.ownership.attributedLines),
      6,
    );
  });

  test('bots hold lines but are summed apart and never listed as owners', async () => {
    const core = await read('packages/core');
    expect(core.ownership.bots).toEqual({ count: 1, lines: 24 });
    expect(core.ownership.owners.map((owner) => owner.identity)).not.toContain('dependabot[bot]');
    // The bot's lines are in the attributed total but not in the people's.
    const people = core.ownership.owners.reduce((total, owner) => total + owner.survivingLines, 0);
    expect(core.ownership.attributedLines - people).toBeCloseTo(24, 6);
  });

  test('shares are of the area’s source and test lines, so people add up to less than all', async () => {
    const web = await read('apps/web');
    const shares = web.ownership.owners.reduce((total, owner) => total + owner.share, 0);
    expect(shares).toBeGreaterThan(0.85);
    expect(shares).toBeLessThan(0.93);
    expect(web.ownership.owners[0]).toMatchObject({ identity: 'ada-l' });
    // Most lines first.
    const lines = web.ownership.owners.map((owner) => owner.survivingLines);
    expect(lines).toEqual([...lines].sort((a, b) => b - a));
  });

  test('coverage is 1 where there is nothing to blame, and the run’s own figure elsewhere', async () => {
    for (const path of ['docs', ...DEMO_SPECIAL_DIRS]) {
      const detail = await read(path);
      expect(detail.ownership.totalLines, path).toBe(0);
      expect(detail.ownership.coverage, path).toBe(1);
    }
    expect((await read('apps/web')).ownership.coverage).toBeCloseTo(0.64, 9);
    const stored = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM run_areas
      WHERE run_id = ${runId} AND ownership_lines = 0 AND ownership_coverage <> 1`);
    expect(stored[0]?.n).toBe(0);
  });

  test('a directory without source or test lines has an empty table', async () => {
    const docs = await read('docs');
    expect(docs.ownership).toMatchObject({
      totalLines: 0,
      owners: [],
      otherPeople: null,
      bots: null,
    });
  });

  test('people beyond the table’s limit are summed into one row that keeps the total', async () => {
    // An area with 30 owners: the table lists the 25 with the most lines and sums the other 5.
    await db.insert(runAreas).values(
      buildRunArea({
        runId,
        id: 900,
        path: 'many-owners',
        isModule: false,
        moduleKind: null,
        depth: 1,
        name: 'many-owners',
        ownershipLines: 1000,
        survivingAttributedLines: 465,
        ownershipCoverage: 1,
      }),
    );
    const rows = await db
      .insert(people)
      .values(
        Array.from({ length: 30 }, (_, index) =>
          buildPerson({
            kind: 'user',
            login: `many-${index}`,
            displayName: `Many ${index}`,
            githubUserId: 930_000 + index,
          }),
        ),
      )
      .returning({ id: people.id });
    await db
      .insert(runPersonStats)
      .values(rows.map((row) => buildRunPersonStats({ runId, personId: row.id, isBot: false })));
    // Lines 30, 29, ... 1: 465 in all.
    await db.insert(runAreaPersonStats).values(
      rows.map((row, index) =>
        buildRunAreaPersonStats({
          runId,
          areaId: 900,
          personId: row.id,
          survivingLines: 30 - index,
          survivingShare: (30 - index) / 1000,
        }),
      ),
    );
    const detail = await read('many-owners');
    expect(detail.ownership.owners).toHaveLength(AREA_OWNERS_LIMIT);
    expect(detail.ownership.owners[0]?.survivingLines).toBe(30);
    expect(detail.ownership.otherPeople).toEqual({ count: 5, lines: 15 });
    expect(listed(detail)).toBeCloseTo(465, 6);
    expect(listed(detail)).toBeCloseTo(detail.ownership.attributedLines, 6);
  });
});

describe('modules', () => {
  test('a module states its own lines, which differ from its subtree when a module is nested in it', async () => {
    const web = await read('apps/web');
    expect(web.area.isModule).toBe(true);
    expect(web.modulePanel).toMatchObject({
      ownLines: 1000,
      busFactor: 1,
      risk: 'single_owner',
      topOwner: { identity: 'ada-l' },
    });
    // The subtree holds the nested module too.
    expect(web.ownership.totalLines).toBe(1200);
    expect(web.modules).toBeNull();

    const widgets = await read('apps/web/widgets');
    expect(widgets.modulePanel).toMatchObject({ ownLines: 200, busFactor: 2, risk: 'none' });
    expect(widgets.ownership.totalLines).toBe(200);
  });

  test('bus factor, risk and top owner exist only for modules', async () => {
    for (const path of [
      'apps',
      'apps/web/src',
      'packages',
      'packages/core/src',
      'docs',
      ...DEMO_SPECIAL_DIRS,
    ]) {
      const detail = await read(path);
      expect(detail.modulePanel, path).toBeNull();
      expect(detail.modules, path).toBeNull();
      for (const child of detail.children.rows) {
        if (!child.isModule) {
          expect(child.busFactor, `${path} > ${child.path}`).toBeNull();
          expect(child.moduleOwnershipLines).toBeNull();
        }
      }
    }
    // A plain directory's rows are still listed with their top owner.
    const apps = await read('apps');
    expect(apps.children.rows.map((row) => [row.path, row.isModule, row.busFactor])).toEqual([
      ['apps/web', true, 1],
    ]);
  });

  test('the root shows the module list instead of owner figures', async () => {
    const root = await read('');
    expect(root.modulePanel).toBeNull();
    expect(root.modules?.map((module) => module.path)).toEqual([
      'packages/core',
      'apps/web',
      'packages/legacy',
      'apps/web/widgets',
      '',
    ]);
    // The root module has no own files here, but its top owner is the one of the files outside any
    // module (the seed gives it some): the list shows the figures the dashboard shows.
    expect(root.modules?.find((module) => module.isRoot)).toMatchObject({ isRoot: true });
  });

  test('sub-areas list the directories directly inside, sorted by an allowlisted key', async () => {
    const root = await read('');
    expect(root.children.rows.map((row) => row.path).sort()).toEqual(['apps', 'docs', 'packages']);
    const byName = await read('', { sort: 'name', dir: 'asc' });
    expect(byName.children.rows.map((row) => row.path)).toEqual(['apps', 'docs', 'packages']);
    const byNameDesc = await read('', { sort: 'name', dir: 'desc' });
    expect(byNameDesc.children.rows.map((row) => row.path)).toEqual(['packages', 'docs', 'apps']);
    // The default is the size, largest first.
    expect(root.children.sort).toEqual({ key: 'lines', dir: 'desc' });
    expect(root.children.rows.map((row) => row.ownershipLines)).toEqual(
      [...root.children.rows.map((row) => row.ownershipLines)].sort((a, b) => b - a),
    );
    expect(root.children.total).toBe(3);
    // A module's row says how many lines are its own.
    const web = await read('apps');
    expect(web.children.rows[0]).toMatchObject({
      ownershipLines: 1200,
      moduleOwnershipLines: 1000,
    });
  });

  test('sort values that are not allowlisted fall back, including inherited property names', async () => {
    for (const sort of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'bogus', '']) {
      const detail = await read('', { sort });
      expect(detail.children.sort.key, sort).toBe('lines');
    }
    for (const sort of AREA_SORTS) {
      const detail = await read('', { sort });
      expect(detail.children.sort).toEqual({ key: sort, dir: defaultAreaSortDir(sort) });
    }
  });
});

describe('weekly activity', () => {
  test('a directory with weekly rows shows its own, one without shows its module’s and says so', async () => {
    const web = await read('apps/web');
    expect(web.activity.source).toEqual({ kind: 'area' });
    expect(web.activity.weeks.length).toBeGreaterThan(20);
    expect(web.activity.series.length).toBeGreaterThan(0);

    const src = await read('apps/web/src');
    expect(src.activity.source).toEqual({ kind: 'module', path: 'apps/web', name: 'web' });
    expect(src.activity.series.length).toBeGreaterThan(0);

    // The escaped path has no weekly rows: its module is the root, which is named as such.
    const escaped = await read(DEMO_SPECIAL_DIRS.at(-1) as string);
    expect(escaped.activity.source).toMatchObject({ kind: 'module', path: '' });
  });

  test('the measure and the range apply, bots are left out and people keep their slots', async () => {
    const prs = await read('apps/web', { metric: 'prs' });
    const commits = await read('apps/web', { metric: 'commits' });
    const sum = (detail: AreaDetail) =>
      detail.activity.series.reduce(
        (total, series) => total + series.values.reduce((a, b) => a + b, 0),
        0,
      );
    expect(sum(commits)).toBeGreaterThan(sum(prs));
    expect(
      commits.activity.series.every(
        (series) => series.personId !== null || series.name === 'Others',
      ),
    ).toBe(true);
    expect(commits.activity.series.map((series) => series.name)).not.toContain('dependabot[bot]');
    for (const series of commits.activity.series) {
      expect(series.values).toHaveLength(commits.activity.weeks.length);
    }
    const ranged = await read('apps/web', { metric: 'commits', range: '90d' });
    expect(ranged.range?.param).toBe('90d');
    expect(sum(ranged)).toBeLessThan(sum(commits));
  });
});

describe('pull requests of an area', () => {
  test('the root lists every merged PR with a human credit, newest first, 25 to a page', async () => {
    const root = await read('');
    const expected = await prsTouching('');
    expect(root.prs.total).toBe(expected.length);
    expect(root.prs.pageSize).toBe(AREA_PRS_PAGE_SIZE);
    expect(root.prs.rows).toHaveLength(AREA_PRS_PAGE_SIZE);
    const dates = root.prs.rows.map((pr) => pr.mergedAt.getTime());
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    expect(root.prs.rows[0]?.authors.length).toBeGreaterThan(0);
    // The unmerged PRs (901 open, 902 closed) are never listed.
    const everything = new Set<number>();
    for (let page = 1; page <= Math.ceil(root.prs.total / AREA_PRS_PAGE_SIZE); page += 1) {
      for (const pr of (await read('', { page })).prs.rows) everything.add(pr.number);
    }
    expect(everything.size).toBe(root.prs.total);
    expect(everything.has(901)).toBe(false);
    expect([...everything].sort((a, b) => a - b)).toEqual(expected);
  });

  test('a directory lists the PRs that touched files under it, and only those', async () => {
    for (const path of [
      'apps/web',
      'apps/web/widgets',
      'packages/core',
      'packages/legacy',
      'docs',
      'docs/img',
    ]) {
      const expected = await prsTouching(path);
      const found = new Set<number>();
      const first = await getArea(db, { runId, path, range: 'all', metric: 'prs' });
      if (first === null) {
        // `docs/img` is not a directory of the run: its PRs belong to `docs`.
        expect(path).toBe('docs/img');
        continue;
      }
      for (
        let page = 1;
        page <= Math.max(1, Math.ceil(first.prs.total / AREA_PRS_PAGE_SIZE));
        page += 1
      ) {
        for (const pr of (await read(path, { page })).prs.rows) found.add(pr.number);
      }
      expect(
        [...found].sort((a, b) => a - b),
        path,
      ).toEqual(expected);
      expect(first.prs.total, path).toBe(expected.length);
    }
  });

  test('a directory’s own wildcard characters match only themselves', async () => {
    // `docs/100%` must not match `docs/100x`, `docs/a b#c%d.e_f` must not match `docs/a b#cXd.eYf`.
    const percent = await read('docs/100%');
    const decoy = await read('docs/100x');
    const touching = await prsTouching('docs/100%');
    expect(percent.prs.total).toBe(touching.length);
    expect(percent.prs.total).toBeGreaterThan(0);
    expect(decoy.prs.total).toBeGreaterThan(0);
    const percentNumbers = new Set(percent.prs.rows.map((pr) => pr.number));
    for (const pr of decoy.prs.rows) expect(percentNumbers.has(pr.number)).toBe(false);
    for (const path of DEMO_SPECIAL_DIRS) {
      expect((await read(path)).prs.total, path).toBe((await prsTouching(path)).length);
    }
  });

  test('the range filters by merge week; a page past the end shows the last one', async () => {
    const all = await read('');
    const ranged = await read('', { range: '2026-01..2026-01' });
    expect(ranged.prs.total).toBeGreaterThan(0);
    expect(ranged.prs.total).toBeLessThan(all.prs.total);
    for (const pr of ranged.prs.rows) {
      expect(pr.mergedAt.getUTCFullYear()).toBe(2026);
      expect(pr.mergedAt.getUTCMonth()).toBeLessThanOrEqual(1);
    }
    const pages = Math.ceil(all.prs.total / AREA_PRS_PAGE_SIZE);
    const last = await read('', { page: pages });
    expect(last.prs.page).toBe(pages);
    const pastTheEnd = await read('', { page: 999 });
    expect(pastTheEnd.prs.page).toBe(pages);
    expect(pastTheEnd.prs.rows.map((pr) => pr.number)).toEqual(
      last.prs.rows.map((pr) => pr.number),
    );
    const empty = await read('', { range: '2020-01..2020-02' });
    expect(empty.prs).toMatchObject({ total: 0, rows: [], page: 1 });
  });

  test('only summaries of the current prompt version are shown', async () => {
    const stale = sql`UPDATE pr_summaries SET prompt_version = 'pr-summary@0'`;
    await db.execute(stale);
    try {
      const root = await read('');
      expect(root.prs.rows.every((pr) => pr.summary === null)).toBe(true);
    } finally {
      await db.execute(sql`UPDATE pr_summaries SET prompt_version = 'pr-summary@1'`);
    }
  });

  test('summaries come with the PR when one exists, and authors are credited non-bot people', async () => {
    const root = await read('');
    const withSummary = root.prs.rows.find((pr) => pr.summary !== null);
    expect(withSummary?.summary).toContain('Adds');
    for (const pr of root.prs.rows) {
      for (const author of pr.authors) expect(author.identity).not.toBe('dependabot[bot]');
    }
  });
});

describe('run scoping', () => {
  test('a PR another run ingested, or merged after the run’s sync, never appears', async () => {
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    const synced = run?.githubSyncedAt as Date;
    const before = (await read('docs')).prs.total;
    // 7001: in `pull_requests` and `pr_files`, but in no run (a newer run ingested it).
    // 7002: in the run's `run_prs`, but merged after the run's sync started.
    // 7003: in the run, merged before the sync, touching docs: it is listed.
    for (const [number, mergedAt] of [
      [7001, new Date(synced.getTime() - 3_600_000)],
      [7002, new Date(synced.getTime() + 3_600_000)],
      [7003, new Date(synced.getTime() - 7_200_000)],
    ] as const) {
      await db.insert(pullRequests).values(
        buildPullRequest({
          repoId: DEMO_REPO_ID,
          number,
          title: `scoping ${number}`,
          mergedAt,
          updatedAtGh: mergedAt,
          authorPersonId: personIds[0] ?? null,
        }),
      );
      await db
        .insert(prFiles)
        .values(buildPrFile({ repoId: DEMO_REPO_ID, prNumber: number, path: 'docs/guide.md' }));
    }
    await db.insert(runPrs).values([7002, 7003].map((prNumber) => buildRunPr({ runId, prNumber })));
    await db
      .insert(runPrCredits)
      .values(
        [7002, 7003].map((prNumber) =>
          buildRunPrCredit({ runId, prNumber, personId: personIds[0] ?? 0, role: 'author' }),
        ),
      );
    const after = await read('docs');
    expect(after.prs.total).toBe(before + 1);
    const numbers = (await read('docs', { page: 1 })).prs.rows.map((pr) => pr.number);
    expect(numbers).toContain(7003);
    expect(numbers).not.toContain(7001);
    expect(numbers).not.toContain(7002);
  });

  test('the previous run answers with its own figures', async () => {
    const previous = await getArea(db, {
      runId: DEMO_PREVIOUS_RUN_ID,
      path: '',
      range: 'all',
      metric: 'prs',
    });
    const current = await read('');
    expect(previous?.run.id).toBe(DEMO_PREVIOUS_RUN_ID);
    expect(previous?.prs.total).toBeLessThan(current.prs.total);
    // The previous run has no area it did not have: the new directories exist in both.
    expect(previous?.area.fileCount).toBe(current.area.fileCount);
  });
});
