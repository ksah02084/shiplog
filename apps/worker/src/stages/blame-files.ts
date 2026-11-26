import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AppError, isAppError, type Logger, mapConcurrent } from '@shiplog/core';
import type { Db } from '@shiplog/db';
import { type BlameFileRecord, writeBlameResults } from '@shiplog/db/write';
import { blameFile, type GitRunner, lsTree } from '@shiplog/git';

/** Segments are loaded in bursts of about this many rows (one `COPY` each). */
const FLUSH_SEGMENTS = 50_000;
const FLUSH_FILES = 500;
/** At least this many files failing together, with none succeeding, is a systemic failure. */
const SYSTEMIC_MIN_FILES = 5;
// A git C-quoted path (bytes >= 0x80 as octal escapes). Cheap pre-check before walking the tree.
const MAYBE_ESCAPED_RE = /\\[0-3][0-7]{2}/;

export interface BlameTarget {
  path: string;
  blobSha: string;
}

export interface BlameBatchInput {
  db: Db;
  git: GitRunner;
  repoId: number;
  repoDir: string;
  headSha: string;
  blameVersion: string;
  ignoreRevs: ReadonlySet<string>;
  concurrency: number;
  fileTimeoutMs: number;
  /** Time (epoch ms) after which no further file is started; files in flight are finished. */
  stopAt: number;
  now(): number;
  /** Files already blamed successfully under this version (from earlier runs). */
  knownOk: number;
  log: Logger;
  signal: AbortSignal;
  onProgress(done: number, total: number): Promise<void>;
}

export interface BlameBatchSummary {
  blamed: number;
  timedOut: number;
  errored: number;
  skipped: number;
  /** Files left alone because the stage budget ran out. */
  notStarted: number;
}

/**
 * Paths of `targets` whose raw name is not valid UTF-8. They are stored C-quoted, and argv cannot
 * carry raw bytes, so blame cannot address them (DATA_MODEL `file_changes.path`).
 */
async function findEscapedPaths(
  git: GitRunner,
  input: { repoDir: string; headSha: string; signal: AbortSignal },
  targets: readonly BlameTarget[],
): Promise<Set<string>> {
  const suspects = new Set(targets.map((t) => t.path).filter((p) => MAYBE_ESCAPED_RE.test(p)));
  const escaped = new Set<string>();
  if (suspects.size === 0) return escaped;
  for await (const entry of lsTree(git, input.repoDir, input.headSha, { signal: input.signal })) {
    if (entry.pathEncoding === 'escaped' && suspects.has(entry.path)) escaped.add(entry.path);
  }
  return escaped;
}

/** Runs `fn` with a temporary ignore-revs file (METRICS §3.4), removed afterwards. */
async function withIgnoreRevsFile<T>(
  revs: ReadonlySet<string>,
  fn: (file: string | null) => Promise<T>,
): Promise<T> {
  if (revs.size === 0) return fn(null);
  const dir = await mkdtemp(join(tmpdir(), 'shiplog-blame-'));
  try {
    const file = join(dir, 'ignore-revs');
    await writeFile(file, `${[...revs].sort().join('\n')}\n`);
    return await fn(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Blames `targets` at `headSha` with a bounded pool and stores each result in the blame cache.
 * A file that times out or that git rejects is stored with that status and left out of the figures
 * rather than failing the run; only a failure of every file (a broken repository, not a bad file)
 * or an abort is thrown. Paths git cannot address are stored as `skipped`.
 */
export async function blameTargets(
  input: BlameBatchInput,
  targets: readonly BlameTarget[],
): Promise<BlameBatchSummary> {
  const { git, db, repoId, blameVersion } = input;
  const summary: BlameBatchSummary = {
    blamed: 0,
    timedOut: 0,
    errored: 0,
    skipped: 0,
    notStarted: 0,
  };
  if (targets.length === 0) return summary;
  const escaped = await findEscapedPaths(git, input, targets);
  const skipped = targets.filter((t) => escaped.has(t.path));
  const todo = targets.filter((t) => !escaped.has(t.path));
  const store = (files: BlameFileRecord[]) =>
    writeBlameResults(db, { repoId, blameVersion, files });
  await store(
    skipped.map((t) => ({ ...t, status: 'skipped', totalLines: 0, durationMs: 0, segments: [] })),
  );
  summary.skipped = skipped.length;

  let pending: BlameFileRecord[] = [];
  let pendingSegments = 0;
  const failure: { first: AppError | null } = { first: null };
  let done = 0;
  const flush = async (): Promise<void> => {
    const files = pending;
    pending = [];
    pendingSegments = 0;
    await store(files);
  };

  await withIgnoreRevsFile(input.ignoreRevs, async (ignoreRevsFile) => {
    await mapConcurrent(
      todo,
      input.concurrency,
      async (target) => {
        if (input.now() >= input.stopAt) {
          summary.notStarted += 1;
          return;
        }
        const startedAt = Date.now();
        const record = await blameOne(input, target, ignoreRevsFile);
        // A timeout row records the budget it ran out of, so it is only retried with a larger one.
        const durationMs =
          record.status === 'timeout' ? input.fileTimeoutMs : Date.now() - startedAt;
        if (record.status === 'ok') summary.blamed += 1;
        else if (record.status === 'timeout') summary.timedOut += 1;
        else if (record.status === 'error') {
          summary.errored += 1;
          failure.first ??= record.error;
        }
        pending.push({ ...record.file, durationMs });
        pendingSegments += record.file.segments.length;
        if (pending.length >= FLUSH_FILES || pendingSegments >= FLUSH_SEGMENTS) await flush();
        done += 1;
        await input.onProgress(done, todo.length);
      },
      { signal: input.signal },
    );
    await flush();
  });
  if (failure.first) {
    // Every file failing (with nothing known to work) means git or the repository is broken, which
    // a retry may fix; a few bad files only cost coverage.
    const isSystemic =
      summary.errored === todo.length && (todo.length >= SYSTEMIC_MIN_FILES || input.knownOk === 0);
    if (isSystemic) throw failure.first;
    input.log.warn(
      { files: summary.errored, code: failure.first.code },
      'some files could not be blamed',
    );
  }
  return summary;
}

type Blamed =
  | { status: 'ok' | 'timeout'; file: BlameFileRecord }
  | { status: 'error'; file: BlameFileRecord; error: AppError };

async function blameOne(
  input: BlameBatchInput,
  target: BlameTarget,
  ignoreRevsFile: string | null,
): Promise<Blamed> {
  const base = { ...target, durationMs: 0 };
  try {
    const result = await blameFile(input.git, input.repoDir, {
      signal: input.signal,
      timeoutMs: input.fileTimeoutMs,
      headSha: input.headSha,
      path: target.path,
      ignoreRevsFile,
    });
    return {
      status: 'ok',
      file: {
        ...base,
        status: 'ok',
        totalLines: result.totalLines,
        segments: result.segments.map((s) => ({ commitSha: s.commitSha, lineCount: s.lines })),
      },
    };
  } catch (error) {
    if (isAppError(error, 'GIT_TIMEOUT')) {
      return {
        status: 'timeout',
        file: { ...base, status: 'timeout', totalLines: 0, segments: [] },
      };
    }
    if (isAppError(error, 'GIT_FAILED') || isAppError(error, 'GIT_PARSE_ERROR')) {
      return {
        status: 'error',
        error,
        file: { ...base, status: 'error', totalLines: 0, segments: [] },
      };
    }
    throw error;
  }
}
