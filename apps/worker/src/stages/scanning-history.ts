import {
  batched,
  buildCommitFacts,
  CLASSIFIER_VERSION,
  type CommitFacts,
  type CommitFactsContext,
  isAppError,
  parseGitattributes,
  parseIgnoreRevs,
  type RunWarning,
  SWEEP_VERSION,
  sha256Hex,
} from '@shiplog/core';
import { countStoredCommits, getUnstoredBlamedShas } from '@shiplog/db/worker';
import {
  clearRevertLinks,
  deleteBlameFilesWithCommits,
  deleteCommits,
  getStoredCommitShas,
  linkRevertedCommits,
  sweepStaleCommits,
  syncFirstParent,
  updateRepoScanMeta,
  updateRunFields,
  writeCommitBatch,
} from '@shiplog/db/write';
import {
  firstParentShas,
  isAncestor,
  logCommits,
  mergeBase,
  readFileAtHead,
  revertedShas,
  revListNoMerges,
  unreachableFrom,
} from '@shiplog/git';
import type { WorkerDeps } from '../deps';
import type { StageContext, StageFn } from '../pipeline/types';
import { readHeadBlobFacts } from './head-blobs';
import { reclassifyScope, reclassifyStoredFacts } from './reclassify';
import { isIncrementalRun, repoDirFor, requireHeadSha, requireRepo, take } from './support';

/** Commits per transaction; each carries its authors and file changes. */
const COMMIT_BATCH_SIZE = 500;

async function countCommits(
  deps: Pick<WorkerDeps, 'git'>,
  repoDir: string,
  head: string,
  signal: AbortSignal,
): Promise<number> {
  const out = await deps.git.runToString(
    ['rev-list', '--count', '--no-merges', '--end-of-options', head, '--'],
    { signal, cwd: repoDir },
  );
  return Number(out.trim());
}

// A force-push leaves the last analyzed commit outside HEAD's history; if the old objects are
// already gone from the clone, git cannot even resolve it, which means the same thing.
async function isHistoryRewritten(
  deps: Pick<WorkerDeps, 'git'>,
  input: { repoDir: string; lastAnalyzedSha: string | null; head: string; signal: AbortSignal },
): Promise<boolean> {
  if (input.lastAnalyzedSha === null) return false;
  try {
    return !(await isAncestor(deps.git, input.repoDir, input.lastAnalyzedSha, input.head, {
      signal: input.signal,
    }));
  } catch (error) {
    if (isAppError(error, 'GIT_FAILED')) return true;
    throw error;
  }
}

/** How the commits of this run are brought up to date (ARCHITECTURE §6). */
type ScanMode =
  /** Everything reachable from HEAD is read again; rows no scan of this run touched are swept. */
  | 'full'
  /** The stored history is intact and only `last_analyzed_sha..HEAD` is read. */
  | 'incremental'
  /** HEAD did not move since the last analysis; nothing is read. */
  | 'unchanged';

/** Streams commits of a selection as storage facts, at most `limit` of them. */
async function writeScanned(
  ctx: StageContext,
  commits: AsyncIterable<CommitFacts>,
  total: number,
): Promise<number> {
  const { deps, run } = ctx;
  const repoId = requireRepo(ctx).id;
  let done = 0;
  for await (const batch of batched(commits, COMMIT_BATCH_SIZE)) {
    await writeCommitBatch(deps.db, {
      repoId,
      runId: run.id,
      classifierVersion: CLASSIFIER_VERSION,
      commits: batch,
    });
    done += batch.length;
    await ctx.progress({ done, total, label: 'Reading commit history' });
  }
  return done;
}

/**
 * Makes the stored commits exactly the non-merge commits reachable from HEAD by set difference:
 * stored shas that are no longer reachable are deleted (their authors and file changes cascade),
 * reachable shas that are not stored are read with `git log --no-walk --stdin`. This is the
 * force-push path and the self-healing fallback whenever the stored history is not what the last
 * analysis would have left (a failed run, a raised `MAX_COMMITS`, hand-edited rows). Returns how
 * many commits were read and how many deleted.
 */
async function reconcile(
  ctx: StageContext,
  facts: CommitFactsContext,
  input: { repoDir: string; head: string },
): Promise<{ scanned: number; removed: number }> {
  const { deps, signal } = ctx;
  const { db, git } = deps;
  const repoId = requireRepo(ctx).id;
  const reachable = new Set<string>();
  for await (const sha of revListNoMerges(git, input.repoDir, input.head, { signal })) {
    reachable.add(sha);
  }
  const stored = await getStoredCommitShas(db, repoId);
  const storedSet = new Set(stored);
  const stale = stored.filter((sha) => !reachable.has(sha));
  const missing = [...reachable].filter((sha) => !storedSet.has(sha));
  const removed = await deleteCommits(db, { repoId, shas: stale });

  async function* scanned(): AsyncGenerator<CommitFacts> {
    async function* shas() {
      yield* missing;
    }
    for await (const commit of logCommits(git, input.repoDir, { shas: shas() }, { signal })) {
      yield buildCommitFacts(commit, facts);
    }
  }
  const scannedCount =
    missing.length === 0 ? 0 : await writeScanned(ctx, scanned(), missing.length);
  return { scanned: scannedCount, removed };
}

/**
 * Blame results that name a commit no longer in history are wrong for the new history: delete the
 * cache rows of those files whole (cascading to their segments) so they are blamed again, rather
 * than reused with some lines missing (ARCHITECTURE §6). Only commits that are not stored are
 * looked at, and of those only the ones HEAD cannot reach count (a merge commit, which is never
 * stored, may own lines too). Returns how many files were dropped from the cache.
 */
async function dropDanglingBlame(
  ctx: StageContext,
  input: { repoDir: string; head: string },
): Promise<number> {
  const { deps, signal } = ctx;
  const repoId = requireRepo(ctx).id;
  const unstored = await getUnstoredBlamedShas(deps.db, repoId);
  if (unstored.length === 0) return 0;
  const dangling = await unreachableFrom(deps.git, input.repoDir, input.head, unstored, { signal });
  if (dangling.size === 0) return 0;
  return deleteBlameFilesWithCommits(deps.db, { repoId, shas: [...dangling] });
}

/**
 * Stage 2: brings `commits`, `commit_authors` and `file_changes` up to date with the non-merge
 * history reachable from HEAD (ADR 0010), classifying paths and flagging sweeps and outliers
 * (METRICS §2.5-§2.6, §3.3). Emails are replaced by HMACs before anything is written. Then marks
 * the first-parent chain, links reverts (§7.5) and records the HEAD files that classify.
 *
 * Full runs, and any run whose stored facts cannot be built on, read all of history. Incremental
 * runs (ARCHITECTURE §6) read only `last_analyzed_sha..HEAD`; after a force-push they reconcile
 * the stored commits with HEAD's history by set difference, delete the blame cache rows that
 * point to dropped commits and warn `history_rewritten`. Facts of commits that are not read again
 * are reclassified in place when the classifier, sweep rules, `.gitattributes`, the ignore list or
 * the generated/binary HEAD paths changed. In every mode the stored facts end up identical to a
 * full scan of HEAD.
 *
 * Idempotent: commits are upserted by sha, and every step repeats safely after a crash.
 */
export const scanningHistory: StageFn = async (ctx) => {
  const { deps, run, signal, log } = ctx;
  const { db, git, config, clock } = deps;
  const repo = requireRepo(ctx);
  const head = requireHeadSha(ctx);
  const repoDir = repoDirFor(config.dataDir, repo.id);
  const warnings: RunWarning[] = [];

  const [gitattributesText, mailmapText, ignoreRevsText] = await Promise.all(
    ['.gitattributes', '.mailmap', '.git-blame-ignore-revs'].map((path) =>
      readFileAtHead(git, repoDir, path, { signal }),
    ),
  );
  const gitattributesHash = sha256Hex(gitattributesText ?? '');
  const blameIgnoreHash = sha256Hex(ignoreRevsText ?? '');
  const mailmapHash = sha256Hex(mailmapText ?? '');

  const total = await countCommits(deps, repoDir, head, signal);
  const limit = Math.min(total, config.maxCommits);
  const rewritten = await isHistoryRewritten(deps, {
    repoDir,
    lastAnalyzedSha: repo.lastAnalyzedSha,
    head,
    signal,
  });

  // The mode: build on stored facts only when the run asks for it and the history fits the commit
  // cap (a capped scan keeps the newest N, a window that moves with every commit, so after an
  // increment the stored set would not be what a full scan writes). The one thing a capped history
  // may still skip is a no-op: HEAD did not move, nothing that classifies changed, and the stored
  // count is exactly the cap. The shortcut also needs the stored history to be complete, which one
  // count shows.
  let mode: ScanMode = 'full';
  if (isIncrementalRun(ctx)) {
    const isCapped = total > config.maxCommits;
    const sameContext =
      repo.classifierVersion === CLASSIFIER_VERSION &&
      repo.sweepVersion === SWEEP_VERSION &&
      repo.gitattributesHash === gitattributesHash &&
      repo.blameIgnoreHash === blameIgnoreHash &&
      repo.classifyPathsHash !== null;
    if (!isCapped) {
      mode =
        repo.lastAnalyzedSha === head &&
        sameContext &&
        (await countStoredCommits(db, repo.id)) === total
          ? 'unchanged'
          : 'incremental';
    } else if (
      repo.lastAnalyzedSha === head &&
      sameContext &&
      (await countStoredCommits(db, repo.id)) === limit
    ) {
      mode = 'unchanged';
    }
  }
  if (total > config.maxCommits) {
    warnings.push({
      code: 'history_truncated',
      message: 'Only the most recent commits were analyzed.',
      data: { scanned: limit, total },
    });
  }
  if (rewritten) {
    warnings.push({
      code: 'history_rewritten',
      message: 'The history was rewritten since the last analysis.',
    });
  }

  // HEAD files that classify old and new commits alike. An unchanged HEAD has the same files.
  let facts: CommitFactsContext | null = null;
  let generatedPaths: ReadonlySet<string> = new Set();
  let binaryPaths: ReadonlySet<string> = new Set();
  const ignoreRevs = parseIgnoreRevs(ignoreRevsText ?? '');
  if (mode !== 'unchanged') {
    const attributes = parseGitattributes(gitattributesText ?? '');
    const blobFacts = await readHeadBlobFacts(deps, {
      repoId: repo.id,
      repoDir,
      headSha: head,
      attributes,
      signal,
      onProgress: (inspected) =>
        ctx.progress({ done: inspected, total: null, label: 'Inspecting files at HEAD' }),
    });
    generatedPaths = blobFacts.generatedPaths;
    binaryPaths = blobFacts.binaryPaths;
    facts = {
      hmacKey: config.emailHmacKey,
      classify: { attributes, generatedPaths },
      binaryPaths,
      ignoreRevs,
    };
  }
  const classifyPathsHash = sha256Hex(
    JSON.stringify([[...generatedPaths].sort(), [...binaryPaths].sort()]),
  );

  let scanned = 0;
  let removed = 0;
  let reclassified = 0;
  let dropped = 0;
  if (facts !== null) {
    const context = facts;
    if (mode === 'full') {
      async function* fullScan(): AsyncGenerator<CommitFacts> {
        for await (const commit of take(
          logCommits(git, repoDir, { range: head }, { signal }),
          limit,
        )) {
          yield buildCommitFacts(commit, context);
        }
      }
      scanned = await writeScanned(ctx, fullScan(), limit);
      removed = await sweepStaleCommits(db, { repoId: repo.id, runId: run.id });
      await updateRunFields(db, run.id, { fromSha: null });
    } else if (rewritten) {
      // The scanned range starts at the merge-base; reconciliation reads exactly the commits
      // after it that are not stored, and removes the stored ones HEAD no longer reaches.
      const base = await mergeBase(git, repoDir, repo.lastAnalyzedSha as string, head, {
        signal,
      }).catch(() => null);
      await updateRunFields(db, run.id, { fromSha: base });
      ({ scanned, removed } = await reconcile(ctx, context, { repoDir, head }));
    } else {
      const last = repo.lastAnalyzedSha as string;
      await updateRunFields(db, run.id, { fromSha: last });
      const expected = total - (await countCommits(deps, repoDir, last, signal));
      async function* newCommits(): AsyncGenerator<CommitFacts> {
        for await (const commit of logCommits(
          git,
          repoDir,
          { range: `${last}..${head}` },
          { signal },
        )) {
          yield buildCommitFacts(commit, context);
        }
      }
      scanned = await writeScanned(ctx, newCommits(), expected);
      // By construction the stored history is now what HEAD reaches. When it is not (a failed
      // run, a raised MAX_COMMITS, edited rows) reconcile, which repairs any difference.
      if ((await countStoredCommits(db, repo.id)) !== total) {
        const result = await reconcile(ctx, context, { repoDir, head });
        scanned += result.scanned;
        removed += result.removed;
        log.warn(result, 'stored history did not match HEAD; reconciled');
      }
    }
  }

  if (mode !== 'unchanged') {
    const chain = new Set<string>();
    for await (const sha of firstParentShas(git, repoDir, head, { signal })) chain.add(sha);
    await syncFirstParent(db, { repoId: repo.id, chain });
    await clearRevertLinks(db, { repoId: repo.id });
    await linkRevertedCommits(db, {
      repoId: repo.id,
      reverts: await revertedShas(git, repoDir, { signal }),
    });
  }

  if (mode === 'incremental' && facts) {
    const scope = reclassifyScope(
      {
        classifierVersion: repo.classifierVersion,
        sweepVersion: repo.sweepVersion,
        gitattributesHash: repo.gitattributesHash,
        blameIgnoreHash: repo.blameIgnoreHash,
        classifyPathsHash: repo.classifyPathsHash,
      },
      {
        gitattributesHash,
        blameIgnoreHash,
        classifyPathsHash,
        generatedPaths,
        binaryPaths,
        ignoreRevs,
      },
    );
    if (scope.kind !== 'none') {
      await ctx.progress({ done: 0, total: null, label: 'Updating file classification' });
      reclassified = await reclassifyStoredFacts(deps, {
        repoId: repo.id,
        scope,
        context: facts,
        signal,
        onProgress: (visited) =>
          ctx.progress({ done: visited, total: null, label: 'Updating file classification' }),
      });
      log.info({ scope: scope.kind, reclassified }, 'stored facts reclassified');
    }
  }

  if (removed > 0 || (rewritten && mode !== 'unchanged')) {
    dropped = await dropDanglingBlame(ctx, { repoDir, head });
  }

  await updateRepoScanMeta(
    db,
    repo.id,
    {
      classifierVersion: CLASSIFIER_VERSION,
      sweepVersion: SWEEP_VERSION,
      gitattributesHash,
      mailmapHash,
      blameIgnoreHash,
      classifyPathsHash:
        mode === 'unchanged' ? (repo.classifyPathsHash as string) : classifyPathsHash,
    },
    clock.now(),
  );

  log.info(
    { mode, scanned, removed, reclassified, droppedBlameFiles: dropped, truncated: total > limit },
    'history scanned',
  );
  return warnings.length > 0 ? { status: 'degraded', warnings } : { status: 'done' };
};
