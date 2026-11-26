import {
  CLASSIFIER_VERSION,
  type ClassificationContext,
  reclassifyCommit,
  SWEEP_VERSION,
} from '@shiplog/core';
import {
  getStoredCommits,
  listAllCommitShas,
  listReclassifyCandidates,
  type StoredCommitFacts,
} from '@shiplog/db/worker';
import {
  type ReclassifiedCommit,
  stampClassifierVersion,
  writeReclassification,
} from '@shiplog/db/write';
import type { WorkerDeps } from '../deps';

/** What a scan stored the repository's facts under, compared with what HEAD says now. */
export interface StoredClassification {
  classifierVersion: number | null;
  sweepVersion: number | null;
  gitattributesHash: string | null;
  blameIgnoreHash: string | null;
  classifyPathsHash: string | null;
}

export interface CurrentClassification {
  gitattributesHash: string;
  blameIgnoreHash: string;
  classifyPathsHash: string;
  generatedPaths: ReadonlySet<string>;
  binaryPaths: ReadonlySet<string>;
  ignoreRevs: ReadonlySet<string>;
}

/**
 * What has to be reclassified (ARCHITECTURE §6):
 *  - `all`: the classifier or sweep rules, or `.gitattributes`, changed, so any file may be
 *    classified differently;
 *  - `partial`: only HEAD's `.git-blame-ignore-revs` and/or its generated-marker and binary paths
 *    changed, which can only affect the commits that list names or the files at those paths;
 *  - `none`.
 */
export type ReclassifyScope =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'partial'; ignoreRevs: readonly string[] | null; paths: readonly string[] | null };

export function reclassifyScope(
  stored: StoredClassification,
  current: CurrentClassification,
): ReclassifyScope {
  if (
    stored.classifierVersion !== CLASSIFIER_VERSION ||
    stored.sweepVersion !== SWEEP_VERSION ||
    stored.gitattributesHash !== current.gitattributesHash
  ) {
    return { kind: 'all' };
  }
  const ignoreChanged = stored.blameIgnoreHash !== current.blameIgnoreHash;
  const pathsChanged = stored.classifyPathsHash !== current.classifyPathsHash;
  if (!ignoreChanged && !pathsChanged) return { kind: 'none' };
  return {
    kind: 'partial',
    ignoreRevs: ignoreChanged ? [...current.ignoreRevs] : null,
    paths: pathsChanged ? [...current.generatedPaths, ...current.binaryPaths] : null,
  };
}

function changed(
  stored: StoredCommitFacts,
  context: ClassificationContext,
): ReclassifiedCommit | null {
  const next = reclassifyCommit(stored, context);
  const before = new Map(stored.files.map((file) => [file.path, file]));
  const files = next.files.filter((file) => {
    const old = before.get(file.path);
    return old && (old.fileClass !== file.fileClass || old.isOutlier !== file.isOutlier);
  });
  const sweepChanged = stored.isSweep !== next.isSweep || stored.sweepReason !== next.sweepReason;
  if (files.length === 0 && !sweepChanged) return null;
  return { sha: stored.sha, isSweep: next.isSweep, sweepReason: next.sweepReason, files };
}

/**
 * Recomputes the HEAD-dependent facts (file classes, outlier flags, sweep verdicts) of stored
 * commits in place, with the same rules a scan applies (`reclassifyCommit`), so the result equals
 * a fresh scan under the current context without reading git again. Commits are visited in
 * ascending sha order in pages and only rows that changed are written; the page cursor is the
 * last sha, so an interrupted pass simply runs again. Returns how many commits changed.
 */
export async function reclassifyStoredFacts(
  deps: Pick<WorkerDeps, 'db'>,
  input: {
    repoId: number;
    scope: Exclude<ReclassifyScope, { kind: 'none' }>;
    context: ClassificationContext;
    signal: AbortSignal;
    onProgress?: (visited: number) => Promise<void>;
  },
): Promise<number> {
  const { db } = deps;
  const { scope } = input;
  let after: string | null = null;
  let visited = 0;
  let changedCommits = 0;
  for (;;) {
    input.signal.throwIfAborted();
    const shas: string[] =
      scope.kind === 'all'
        ? await listAllCommitShas(db, { repoId: input.repoId, after })
        : await listReclassifyCandidates(db, {
            repoId: input.repoId,
            after,
            ignoreRevs: scope.ignoreRevs,
            paths: scope.paths,
          });
    if (shas.length === 0) break;
    const stored = await getStoredCommits(db, { repoId: input.repoId, shas });
    const updates = stored.flatMap((commit) => changed(commit, input.context) ?? []);
    await writeReclassification(db, { repoId: input.repoId, commits: updates });
    changedCommits += updates.length;
    visited += shas.length;
    await input.onProgress?.(visited);
    after = shas[shas.length - 1] ?? null;
  }
  await stampClassifierVersion(db, { repoId: input.repoId, classifierVersion: CLASSIFIER_VERSION });
  return changedCommits;
}
