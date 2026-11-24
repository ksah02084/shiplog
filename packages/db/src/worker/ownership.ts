import { batched, getOrCreate } from '@shiplog/core';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { commits, runAreaPersonStats, runAreas, runFiles, runPersonStats } from '../schema';
import { readCommitAuthors } from './aggregation';

// Inputs of the `analyzing_ownership` stage (METRICS §3.4, §7). The run's HEAD snapshot is
// `run_files`; blame results come from the cache tables, joined to it so only files that are at
// HEAD count.

const LOOKUP_BATCH = 1000;
const SEGMENT_PAGE = 20_000;

export interface OwnershipFileRow {
  path: string;
  blobSha: string;
  lineCount: number;
  areaId: number;
  moduleAreaId: number;
}

/** Source and test files of the HEAD snapshot that have lines, in path order. */
export async function getOwnershipFiles(db: Db, runId: string): Promise<OwnershipFileRow[]> {
  return db
    .select({
      path: runFiles.path,
      blobSha: runFiles.blobSha,
      lineCount: runFiles.lineCount,
      areaId: runFiles.areaId,
      moduleAreaId: runFiles.moduleAreaId,
    })
    .from(runFiles)
    .where(
      and(
        eq(runFiles.runId, runId),
        inArray(runFiles.fileClass, ['source', 'test']),
        gt(runFiles.lineCount, 0),
      ),
    )
    .orderBy(asc(runFiles.path));
}

interface BlameScope {
  repoId: number;
  runId: string;
  blameVersion: string;
}

/**
 * Paths at HEAD whose blame is cached under `blameVersion`, with the cached status. A `timeout` row
 * counts only while `timeoutBudgetMs` is no larger than the budget it timed out with (stored in
 * `duration_ms`): with more time the file may succeed, so it is blamed again.
 */
export async function getCachedBlamePaths(
  db: Db,
  scope: BlameScope & { timeoutBudgetMs: number },
): Promise<Map<string, 'ok' | 'skipped' | 'timeout'>> {
  const rows = await db.execute<{ path: string; status: 'ok' | 'skipped' | 'timeout' }>(sql`
    select rf.path, bf.status from run_files rf
    join blame_files bf on bf.repo_id = ${scope.repoId} and bf.path = rf.path
      and bf.blob_sha = rf.blob_sha and bf.blame_version = ${scope.blameVersion}
    where rf.run_id = ${scope.runId}::uuid
      and (bf.status in ('ok', 'skipped')
        or (bf.status = 'timeout' and bf.duration_ms >= ${scope.timeoutBudgetMs}))
  `);
  return new Map(rows.map((row) => [row.path, row.status]));
}

/** Commits flagged as sweeps by the history scan (METRICS §2.6). */
export async function getSweepShas(db: Db, repoId: number): Promise<string[]> {
  const rows = await db
    .select({ sha: commits.sha })
    .from(commits)
    .where(and(eq(commits.repoId, repoId), eq(commits.isSweep, true)))
    .orderBy(asc(commits.sha));
  return rows.map((row) => row.sha);
}

const SEGMENTS_FROM_SQL = `
  from run_files rf
  join blame_files bf on bf.repo_id = $1::bigint and bf.path = rf.path
    and bf.blob_sha = rf.blob_sha and bf.blame_version = $2 and bf.status = 'ok'
  join blame_segments bs on bs.repo_id = bf.repo_id and bs.path = bf.path
    and bs.blob_sha = bf.blob_sha and bs.blame_version = bf.blame_version
  where rf.run_id = $3::uuid`;

const SEGMENTS_FROM = (scope: BlameScope) => sql`
  from run_files rf
  join blame_files bf on bf.repo_id = ${scope.repoId} and bf.path = rf.path
    and bf.blob_sha = rf.blob_sha and bf.blame_version = ${scope.blameVersion} and bf.status = 'ok'
  join blame_segments bs on bs.repo_id = bf.repo_id and bs.path = bf.path
    and bs.blob_sha = bf.blob_sha and bs.blame_version = bf.blame_version
  where rf.run_id = ${scope.runId}::uuid`;

/** Distinct commits that own at least one blamed line at HEAD. */
export async function getBlamedShas(db: Db, scope: BlameScope): Promise<string[]> {
  const rows = await db.execute<{ sha: string }>(
    sql`select distinct bs.commit_sha as sha ${SEGMENTS_FROM(scope)} order by 1`,
  );
  return rows.map((row) => row.sha);
}

export interface BlamedCommitRow {
  sha: string;
  authoredAt: Date;
  isSweep: boolean;
  subject: string;
  /** Persons of the git author and the trailer co-authors (`person_aliases`). */
  authorPersonIds: number[];
}

/** Scanned commits among `shas`; a sha that is not in the history is simply absent. */
export async function getBlamedCommits(
  db: Db,
  repoId: number,
  shas: readonly string[],
): Promise<BlamedCommitRow[]> {
  const found: BlamedCommitRow[] = [];
  for await (const batch of batched(shas, LOOKUP_BATCH)) {
    const rows = await db
      .select({
        sha: commits.sha,
        authoredAt: commits.authoredAt,
        isSweep: commits.isSweep,
        subject: commits.subject,
      })
      .from(commits)
      .where(and(eq(commits.repoId, repoId), inArray(commits.sha, batch)));
    const authors = await readCommitAuthors(db, repoId, batch);
    for (const row of rows) found.push({ ...row, authorPersonIds: authors.get(row.sha) ?? [] });
  }
  return found;
}

export interface AreaCommitLines {
  areaId: number;
  commitSha: string;
  lines: number;
}

/**
 * Blamed lines per (directory area, commit) over the files at HEAD, in key order, read through one
 * database cursor in pages. Grouping in the database keeps the volume far below the number of
 * segments, and the join runs once.
 */
export async function* streamBlameAreaLines(
  db: Db,
  scope: BlameScope & { pageSize?: number },
): AsyncGenerator<AreaCommitLines[]> {
  const query = `
    select rf.area_id, bs.commit_sha, sum(bs.line_count)::text as lines ${SEGMENTS_FROM_SQL}
    group by rf.area_id, bs.commit_sha
    order by rf.area_id, bs.commit_sha`;
  const cursor = db.$client
    .unsafe(query, [scope.repoId, scope.blameVersion, scope.runId])
    .cursor(scope.pageSize ?? SEGMENT_PAGE);
  for await (const rows of cursor) {
    yield (rows as unknown as { area_id: number; commit_sha: string; lines: string }[]).map(
      (row) => ({
        areaId: row.area_id,
        commitSha: row.commit_sha,
        lines: Number(row.lines),
      }),
    );
  }
}

export interface OwnershipAreaRow {
  id: number;
  parentId: number | null;
  isModule: boolean;
}

/** The run's directory tree in id order (a parent has a lower id than its children). */
export async function getOwnershipAreas(db: Db, runId: string): Promise<OwnershipAreaRow[]> {
  return db
    .select({ id: runAreas.id, parentId: runAreas.parentId, isModule: runAreas.isModule })
    .from(runAreas)
    .where(eq(runAreas.runId, runId))
    .orderBy(asc(runAreas.id));
}

export interface OwnershipPersonRow {
  personId: number;
  isBot: boolean;
  linesAddedOwnership: number;
  lastContributionAt: Date;
}

/** People of the run with what ownership needs from `run_person_stats`. */
export async function getOwnershipPeople(db: Db, runId: string): Promise<OwnershipPersonRow[]> {
  return db
    .select({
      personId: runPersonStats.personId,
      isBot: runPersonStats.isBot,
      linesAddedOwnership: runPersonStats.linesAddedOwnership,
      lastContributionAt: runPersonStats.lastContributionAt,
    })
    .from(runPersonStats)
    .where(eq(runPersonStats.runId, runId));
}

/** `last_at` of the given (area, person) pairs in `run_area_person_stats`, keyed `areaId:personId`. */
export async function getAreaPersonLastAt(
  db: Db,
  runId: string,
  pairs: readonly { areaId: number; personId: number }[],
): Promise<Map<string, Date>> {
  const found = new Map<string, Date>();
  const byArea = new Map<number, number[]>();
  for (const pair of pairs) getOrCreate(byArea, pair.areaId, () => []).push(pair.personId);
  for await (const batch of batched([...byArea], LOOKUP_BATCH)) {
    const rows = await db
      .select({
        areaId: runAreaPersonStats.areaId,
        personId: runAreaPersonStats.personId,
        lastAt: runAreaPersonStats.lastAt,
      })
      .from(runAreaPersonStats)
      .where(
        and(
          eq(runAreaPersonStats.runId, runId),
          inArray(
            runAreaPersonStats.areaId,
            batch.map(([areaId]) => areaId),
          ),
        ),
      );
    const wanted = new Set(batch.flatMap(([areaId, ids]) => ids.map((id) => `${areaId}:${id}`)));
    for (const row of rows) {
      const key = `${row.areaId}:${row.personId}`;
      if (wanted.has(key)) found.set(key, row.lastAt);
    }
  }
  return found;
}
