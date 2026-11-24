import { batched } from '@shiplog/core';
import { type SQL, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { blameFiles } from '../schema';
import { copyRows } from './copy';

// The blame cache (DATA_MODEL `blame_files` / `blame_segments`) is keyed by blob, so unchanged files
// are never blamed twice.

const KEY_BATCH = 1000;

export interface BlameFileRecord {
  path: string;
  blobSha: string;
  status: 'ok' | 'timeout' | 'skipped' | 'error';
  totalLines: number;
  durationMs: number;
  /** One entry per blamed commit; empty unless the status is `ok`. */
  segments: readonly { commitSha: string; lineCount: number }[];
}

const keysOf = (files: readonly { path: string; blobSha: string }[]): SQL =>
  sql.join(
    files.map((file) => sql`(${file.path}, ${file.blobSha})`),
    sql`, `,
  );

const forFiles = (repoId: number, blameVersion: string, files: readonly BlameFileRecord[]): SQL =>
  sql`${blameFiles.repoId} = ${repoId} and ${blameFiles.blameVersion} = ${blameVersion}
    and (${blameFiles.path}, ${blameFiles.blobSha}) in (${keysOf(files)})`;

/**
 * Stores blame results, replacing earlier rows for the same files. A file only reads as `ok` once
 * all its segments are in: it is first stored as `error`, its segments are loaded with `COPY`
 * (the load is one statement), and then it is promoted, so an interrupted write never leaves a
 * cache entry that looks complete.
 */
export async function writeBlameResults(
  db: Db,
  input: { repoId: number; blameVersion: string; files: readonly BlameFileRecord[] },
): Promise<void> {
  const { repoId, blameVersion } = input;
  for await (const files of batched(input.files, KEY_BATCH)) {
    // Deleting a file row cascades to its segments.
    await db.delete(blameFiles).where(forFiles(repoId, blameVersion, files));
    await db.insert(blameFiles).values(
      files.map((file) => ({
        repoId,
        blameVersion,
        path: file.path,
        blobSha: file.blobSha,
        status: file.status === 'ok' ? ('error' as const) : file.status,
        totalLines: file.totalLines,
        durationMs: file.durationMs,
      })),
    );
    const withSegments = files.filter((file) => file.segments.length > 0);
    await copyRows(
      db,
      'blame_segments',
      ['repo_id', 'path', 'blob_sha', 'blame_version', 'commit_sha', 'line_count'],
      (function* () {
        for (const file of withSegments) {
          for (const segment of file.segments) {
            yield [
              repoId,
              file.path,
              file.blobSha,
              blameVersion,
              segment.commitSha,
              segment.lineCount,
            ];
          }
        }
      })(),
    );
    const done = files.filter((file) => file.status === 'ok');
    if (done.length > 0) {
      await db
        .update(blameFiles)
        .set({ status: 'ok' })
        .where(forFiles(repoId, blameVersion, done));
    }
  }
}

/**
 * Drops cache rows the run no longer needs: other blame versions and blobs that are not at the
 * run's HEAD any more. Without this the cache would grow with every changed file for good.
 */
export async function pruneBlameCache(
  db: Db,
  input: { repoId: number; runId: string; blameVersion: string },
): Promise<void> {
  await db.execute(sql`
    delete from blame_files bf
    where bf.repo_id = ${input.repoId}
      and not exists (
        select 1 from run_files rf
        where rf.run_id = ${input.runId}::uuid and rf.path = bf.path and rf.blob_sha = bf.blob_sha
          and bf.blame_version = ${input.blameVersion}
      )
  `);
}

/**
 * Deletes the blame cache rows of files whose segments point to commits no longer in history,
 * together with all their segments (cascade). Deleting only the segments would leave an `ok`
 * file with too few lines; this way the file is blamed whole again. `shas` are the dangling
 * commits. Returns how many files were deleted.
 */
export async function deleteBlameFilesWithCommits(
  db: Db,
  input: { repoId: number; shas: readonly string[] },
): Promise<number> {
  let deleted = 0;
  for await (const shas of batched(input.shas, KEY_BATCH)) {
    const result = await db.execute(sql`
      delete from blame_files bf
      where bf.repo_id = ${input.repoId}
        and exists (
          select 1 from blame_segments s
          where s.repo_id = bf.repo_id and s.path = bf.path and s.blob_sha = bf.blob_sha
            and s.blame_version = bf.blame_version
            and s.commit_sha in (${sql.join(
              shas.map((sha) => sql`${sha}`),
              sql`, `,
            )}))
    `);
    deleted += result.count;
  }
  return deleted;
}
