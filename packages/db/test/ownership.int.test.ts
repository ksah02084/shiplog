import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, type Db } from '../src';
import {
  blameFiles,
  blameSegments,
  people,
  repos,
  runAreaPersonStats,
  runAreas,
  runPersonStats,
  runPersonWeekly,
  runRepoStats,
  runs,
} from '../src/schema';
import {
  buildPerson,
  buildRepo,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunFile,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunRepoStats,
  fakeSha,
  resetDb,
  setupTestDb,
} from '../src/testing';
import {
  getAreaPersonLastAt,
  getBlamedShas,
  getCachedBlamePaths,
  getOwnershipFiles,
  streamBlameAreaLines,
} from '../src/worker';
import {
  type BlameFileRecord,
  pruneBlameCache,
  writeBlameResults,
  writeRunFiles,
  writeRunOwnership,
} from '../src/write';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const V1 = 'v1';
const A = fakeSha(0xa);
const B = fakeSha(0xb);
const C = fakeSha(0xc);

async function newRepoAndRun(): Promise<{ repoId: number; runId: string }> {
  const [repo] = await db.insert(repos).values(buildRepo()).returning();
  const repoId = repo?.id as number;
  const [run] = await db.insert(runs).values(buildRun({ repoId })).returning();
  return { repoId, runId: run?.id as string };
}

/** A `run_files` row as `writeRunFiles` takes it (without the run id). */
function fileRow(over: Partial<Parameters<typeof buildRunFile>[0]>) {
  const { runId: _runId, ...row } = buildRunFile({ runId: '', ...over });
  return row;
}

const ok = (path: string, blobSha: string, segments: [string, number][]): BlameFileRecord => ({
  path,
  blobSha,
  status: 'ok',
  totalLines: segments.reduce((s, [, n]) => s + n, 0),
  durationMs: 3,
  segments: segments.map(([commitSha, lineCount]) => ({ commitSha, lineCount })),
});

describe('the blame cache', () => {
  test('stores segments, replaces earlier rows and reads back through the HEAD snapshot', async () => {
    const { repoId, runId } = await newRepoAndRun();
    const blobs = {
      'a.ts': fakeSha(1),
      'b.ts': fakeSha(2),
      'c.ts': fakeSha(3),
      'd.ts': fakeSha(4),
    };
    await writeRunFiles(db, runId, [
      fileRow({ path: 'a.ts', blobSha: blobs['a.ts'], areaId: 0 }),
      fileRow({ path: 'b.ts', blobSha: blobs['b.ts'], areaId: 1 }),
      fileRow({ path: 'c.ts', blobSha: blobs['c.ts'], areaId: 1 }),
      fileRow({ path: 'd.ts', blobSha: blobs['d.ts'], areaId: 1 }),
    ]);
    await writeBlameResults(db, {
      repoId,
      blameVersion: V1,
      files: [
        ok('a.ts', blobs['a.ts'], [
          [A, 4],
          [B, 6],
        ]),
        ok('b.ts', blobs['b.ts'], [
          [A, 1],
          [C, 9],
        ]),
        {
          path: 'c.ts',
          blobSha: blobs['c.ts'],
          status: 'timeout',
          totalLines: 0,
          durationMs: 30000,
          segments: [],
        },
        {
          path: 'd.ts',
          blobSha: blobs['d.ts'],
          status: 'skipped',
          totalLines: 0,
          durationMs: 0,
          segments: [],
        },
      ],
    });
    const scope = { repoId, runId, blameVersion: V1, timeoutBudgetMs: 30_000 };
    // A timeout is reused with the same budget, and retried only when the budget has grown.
    expect([...(await getCachedBlamePaths(db, scope))].sort()).toEqual([
      ['a.ts', 'ok'],
      ['b.ts', 'ok'],
      ['c.ts', 'timeout'],
      ['d.ts', 'skipped'],
    ]);
    expect(
      [...(await getCachedBlamePaths(db, { ...scope, timeoutBudgetMs: 60_000 })).keys()].sort(),
    ).toEqual(['a.ts', 'b.ts', 'd.ts']);
    expect(await getBlamedShas(db, scope)).toEqual([A, B, C]);
    const pages: unknown[] = [];
    for await (const page of streamBlameAreaLines(db, { ...scope, pageSize: 2 })) pages.push(page);
    expect(pages.flat()).toEqual([
      { areaId: 0, commitSha: A, lines: 4 },
      { areaId: 0, commitSha: B, lines: 6 },
      { areaId: 1, commitSha: A, lines: 1 },
      { areaId: 1, commitSha: C, lines: 9 },
    ]);
    expect(pages).toHaveLength(2);

    // Writing again replaces the file and its segments instead of conflicting.
    await writeBlameResults(db, {
      repoId,
      blameVersion: V1,
      files: [ok('c.ts', blobs['c.ts'], [[B, 2]]), ok('a.ts', blobs['a.ts'], [[C, 10]])],
    });
    expect(await getBlamedShas(db, scope)).toEqual([A, B, C]);
    const a = await db
      .select()
      .from(blameSegments)
      .where(and(eq(blameSegments.repoId, repoId), eq(blameSegments.path, 'a.ts')));
    expect(a.map((s) => [s.commitSha, s.lineCount])).toEqual([[C, 10]]);
    const files = await db.select().from(blameFiles);
    expect(files.map((f) => [f.path, f.status]).sort()).toEqual([
      ['a.ts', 'ok'],
      ['b.ts', 'ok'],
      ['c.ts', 'ok'],
      ['d.ts', 'skipped'],
    ]);
  });

  test('a cache entry is not complete until its segments are in', async () => {
    const { repoId } = await newRepoAndRun();
    // The state after the first step of a write that never finished.
    await db.insert(blameFiles).values({
      repoId,
      path: 'x.ts',
      blobSha: fakeSha(9),
      blameVersion: V1,
      status: 'error',
      totalLines: 5,
      durationMs: 1,
    });
    const { runId } = await newRepoAndRun();
    expect(
      (await getCachedBlamePaths(db, { repoId, runId, blameVersion: V1, timeoutBudgetMs: 1 })).size,
    ).toBe(0);
  });

  test('prune keeps only rows of the current version for blobs at HEAD', async () => {
    const { repoId, runId } = await newRepoAndRun();
    const head = fakeSha(1);
    const old = fakeSha(2);
    await writeRunFiles(db, runId, [fileRow({ path: 'a.ts', blobSha: head })]);
    await writeBlameResults(db, {
      repoId,
      blameVersion: V1,
      files: [
        ok('a.ts', head, [[A, 1]]),
        ok('a.ts', old, [[B, 1]]),
        ok('gone.ts', fakeSha(3), [[C, 1]]),
      ],
    });
    await writeBlameResults(db, {
      repoId,
      blameVersion: 'v0',
      files: [ok('a.ts', head, [[A, 1]])],
    });
    await pruneBlameCache(db, { repoId, runId, blameVersion: V1 });
    const rows = await db.select().from(blameFiles);
    expect(rows.map((r) => [r.path, r.blobSha, r.blameVersion])).toEqual([['a.ts', head, V1]]);
    expect(await db.select().from(blameSegments)).toHaveLength(1);
  });

  test('ownership files are the source and test files with lines, in path order', async () => {
    const { runId } = await newRepoAndRun();
    await writeRunFiles(db, runId, [
      fileRow({ path: 'z.ts', fileClass: 'test' }),
      fileRow({ path: 'a.ts', fileClass: 'source' }),
      fileRow({ path: 'docs.md', fileClass: 'docs' }),
      fileRow({ path: 'empty.ts', lineCount: 0 }),
      fileRow({ path: 'gen.ts', fileClass: 'generated' }),
    ]);
    expect((await getOwnershipFiles(db, runId)).map((f) => f.path)).toEqual(['a.ts', 'z.ts']);
  });
});

describe('writeRunOwnership', () => {
  async function seed() {
    const { runId } = await newRepoAndRun();
    const [ada] = await db.insert(people).values(buildPerson()).returning();
    const [bob] = await db.insert(people).values(buildPerson()).returning();
    const [adaId, bobId] = [ada?.id as number, bob?.id as number];
    await db.insert(runRepoStats).values(buildRunRepoStats({ runId }));
    await db
      .insert(runAreas)
      .values([
        buildRunArea({ runId, id: 0, path: '', ownershipCoverage: 0 }),
        buildRunArea({ runId, id: 1, path: 'src', parentId: 0, depth: 1, ownershipCoverage: 0 }),
      ]);
    await db
      .insert(runPersonStats)
      .values([
        buildRunPersonStats({ runId, personId: adaId }),
        buildRunPersonStats({ runId, personId: bobId }),
      ]);
    await db
      .insert(runPersonWeekly)
      .values([
        buildRunPersonWeekly({ runId, personId: adaId, week: '2026-01-05' }),
        buildRunPersonWeekly({ runId, personId: bobId, week: '2026-01-05' }),
      ]);
    await db
      .insert(runAreaPersonStats)
      .values([buildRunAreaPersonStats({ runId, personId: adaId, areaId: 0 })]);
    return { runId, adaId, bobId };
  }

  const rowsFor = (adaId: number, bobId: number) => ({
    method: 'sampled' as const,
    coverage: 0.5,
    survivingLinesAttributed: 7.5,
    modulesAtRisk: 1,
    persons: [
      {
        personId: adaId,
        survivingLines: 5,
        survivingShare: 0.5,
        survivalRate: 0.25,
        modulesTopOwner: 1,
        modulesSoleKnowledge: 1,
      },
      {
        personId: bobId,
        survivingLines: 2.5,
        survivingShare: 0.25,
        survivalRate: null,
        modulesTopOwner: 0,
        modulesSoleKnowledge: 0,
      },
    ],
    weekly: [
      { personId: adaId, week: '2026-01-05', survivingLines: 5 },
      // A week in which bob wrote nothing else: the row is created.
      { personId: bobId, week: '2025-12-29', survivingLines: 2.5 },
    ],
    areaPersons: [
      {
        areaId: 0,
        personId: adaId,
        survivingLines: 5,
        survivingShare: 0.5,
        firstAt: new Date(1),
        lastAt: new Date(2),
      },
      {
        areaId: 1,
        personId: bobId,
        survivingLines: 2.5,
        survivingShare: 0.25,
        firstAt: new Date('2025-12-29T00:00:00Z'),
        lastAt: new Date('2026-01-02T00:00:00Z'),
      },
    ],
    areas: [
      {
        areaId: 0,
        moduleOwnershipLines: 10,
        survivingAttributedLines: 7.5,
        ownershipCoverage: 0.5,
        busFactor: null,
        topOwnerPersonId: null,
        topOwnerShare: null,
        topOwnerLastActiveAt: null,
        risk: 'none' as const,
      },
      {
        areaId: 1,
        moduleOwnershipLines: null,
        survivingAttributedLines: 7.5,
        ownershipCoverage: 0.5,
        busFactor: 1,
        topOwnerPersonId: adaId,
        topOwnerShare: 1 / 3,
        topOwnerLastActiveAt: new Date('2026-01-03T00:00:00Z'),
        risk: 'single_owner' as const,
      },
    ],
  });

  test('updates the ownership columns, creates missing rows, and leaves the rest alone', async () => {
    const { runId, adaId, bobId } = await seed();
    await writeRunOwnership(db, runId, rowsFor(adaId, bobId));

    const [ada] = await db
      .select()
      .from(runPersonStats)
      .where(and(eq(runPersonStats.runId, runId), eq(runPersonStats.personId, adaId)));
    expect(ada).toMatchObject({
      survivingLines: 5,
      survivingShare: 0.5,
      survivalRate: 0.25,
      modulesTopOwner: 1,
      modulesSoleKnowledge: 1,
      commits: 1,
      linesAddedOwnership: 10,
    });
    const weekly = await db.select().from(runPersonWeekly).where(eq(runPersonWeekly.runId, runId));
    expect(weekly.map((w) => [w.personId, w.week, w.survivingLines, w.commits]).sort()).toEqual(
      [
        [adaId, '2026-01-05', 5, 1],
        [bobId, '2025-12-29', 2.5, 0],
        [bobId, '2026-01-05', 0, 1],
      ].sort(),
    );
    const pairs = await db
      .select()
      .from(runAreaPersonStats)
      .where(eq(runAreaPersonStats.runId, runId));
    expect(pairs.map((p) => [p.areaId, p.personId, p.survivingLines, p.commits])).toEqual(
      expect.arrayContaining([
        [0, adaId, 5, 1], // existing row: commits kept
        [1, bobId, 2.5, 0], // new row
      ]),
    );
    const areas = await db.select().from(runAreas).where(eq(runAreas.runId, runId));
    expect(areas.find((a) => a.id === 1)).toMatchObject({
      busFactor: 1,
      topOwnerPersonId: adaId,
      topOwnerShare: 1 / 3,
      risk: 'single_owner',
      ownershipCoverage: 0.5,
    });
    expect(areas.find((a) => a.id === 0)?.moduleOwnershipLines).toBe(10);
    expect(areas.find((a) => a.id === 1)?.moduleOwnershipLines).toBeNull();
    expect(areas.find((a) => a.id === 1)?.topOwnerLastActiveAt).toEqual(
      new Date('2026-01-03T00:00:00Z'),
    );
    const [stats] = await db.select().from(runRepoStats).where(eq(runRepoStats.runId, runId));
    expect(stats).toMatchObject({ survivingLinesAttributed: 7.5, modulesAtRisk: 1 });
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    expect(run).toMatchObject({ ownershipMethod: 'sampled', ownershipCoverage: 0.5 });
  });

  test('is idempotent and a second write with other values replaces the first completely', async () => {
    const { runId, adaId, bobId } = await seed();
    const first = rowsFor(adaId, bobId);
    await writeRunOwnership(db, runId, first);
    const snapshot = async () => ({
      persons: await db.select().from(runPersonStats).where(eq(runPersonStats.runId, runId)),
      weekly: await db.select().from(runPersonWeekly).where(eq(runPersonWeekly.runId, runId)),
      pairs: await db.select().from(runAreaPersonStats).where(eq(runAreaPersonStats.runId, runId)),
      areas: await db.select().from(runAreas).where(eq(runAreas.runId, runId)),
    });
    const once = await snapshot();
    await writeRunOwnership(db, runId, first);
    expect(await snapshot()).toEqual(once);

    // A different outcome (e.g. after a cap change): nothing of the first one survives.
    await writeRunOwnership(db, runId, {
      ...first,
      method: 'full',
      coverage: 1,
      survivingLinesAttributed: 0,
      modulesAtRisk: 0,
      persons: [],
      weekly: [],
      areaPersons: [],
      areas: first.areas.map((a) => ({
        ...a,
        busFactor: null,
        topOwnerPersonId: null,
        topOwnerShare: null,
        topOwnerLastActiveAt: null,
        risk: 'none' as const,
        survivingAttributedLines: 0,
        ownershipCoverage: 1,
      })),
    });
    const after = await snapshot();
    expect(
      after.persons.every(
        (p) => p.survivingLines === 0 && p.survivalRate === null && p.modulesTopOwner === 0,
      ),
    ).toBe(true);
    // Rows that only existed for ownership are gone; rows with other activity stay.
    expect(after.weekly.map((w) => [w.personId, w.week]).sort()).toEqual(
      [
        [adaId, '2026-01-05'],
        [bobId, '2026-01-05'],
      ].sort(),
    );
    expect(after.weekly.every((w) => w.survivingLines === 0)).toBe(true);
    expect(after.pairs.map((p) => [p.areaId, p.personId])).toEqual([[0, adaId]]);
    expect(after.pairs[0]?.survivingLines).toBe(0);
    expect(after.areas.every((a) => a.risk === 'none' && a.busFactor === null)).toBe(true);
  });

  test('area last activity of owners is looked up by pair', async () => {
    const { runId, adaId, bobId } = await seed();
    await db.insert(runAreaPersonStats).values(
      buildRunAreaPersonStats({
        runId,
        personId: bobId,
        areaId: 1,
        lastAt: new Date('2026-02-02T00:00:00Z'),
      }),
    );
    const found = await getAreaPersonLastAt(db, runId, [
      { areaId: 1, personId: bobId },
      { areaId: 0, personId: adaId },
      { areaId: 1, personId: adaId },
    ]);
    expect([...found.keys()].sort()).toEqual([`0:${adaId}`, `1:${bobId}`].sort());
    expect(found.get(`1:${bobId}`)).toEqual(new Date('2026-02-02T00:00:00Z'));
  });
});
