import { mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AppError, isAppError } from '@shiplog/core';
import { attachRepoToRun, markRepoHidden, updateRunFields, upsertRepo } from '@shiplog/db/write';
import { cloneBare, fetchDefaultBranch, headSha, writeCommitGraph } from '@shiplog/git';
import { fetchRepoMeta } from '@shiplog/github';
import type { StageFn } from '../pipeline/types';
import { repoDirFor } from './support';

async function isBareRepo(dir: string): Promise<boolean> {
  return stat(join(dir, 'HEAD')).then(
    (info) => info.isFile(),
    () => false,
  );
}

/**
 * Stage 1: resolves the repository on GitHub, enforces the private-repo and size policies,
 * resolves duplicates (a rename leads to the same repository id), and clones or fetches it
 * (ARCHITECTURE §4.2). Reads `repos` indirectly through GitHub; writes `repos`, `repo_names`,
 * `runs.repo_id` and `runs.head_sha`.
 */
export const cloning: StageFn = async (ctx) => {
  const { deps, run, signal, log } = ctx;
  const { db, git, github, config, clock } = deps;
  const requested = { owner: run.requestedOwner, name: run.requestedName };

  await ctx.progress({ done: 0, total: null, label: 'Looking up the repository' });
  const { meta } = await fetchRepoMeta(github, requested, { signal }).catch(
    async (error: unknown) => {
      // A known repository that GitHub no longer shows us (deleted, or access lost) must stop
      // appearing in public pages and images: it is marked private, its data is kept.
      if (isAppError(error, 'REPO_NOT_FOUND')) {
        const hidden = await markRepoHidden(db, requested, clock.now());
        if (hidden > 0)
          log.warn({ hidden }, 'repository not found on github; hidden from public pages');
      }
      throw error;
    },
  );
  if (meta.isPrivate && !config.allowPrivateRepos) {
    // It may have been public when it was analyzed: hide what is stored before refusing.
    await markRepoHidden(db, { repoId: meta.id }, clock.now());
    throw new AppError('REPO_PRIVATE_NOT_ALLOWED', 'repository is private');
  }
  if (meta.sizeKb > config.maxRepoSizeMb * 1024) {
    throw new AppError('REPO_TOO_LARGE', 'repository exceeds the size limit', {
      details: { sizeKb: meta.sizeKb, maxMb: config.maxRepoSizeMb },
    });
  }

  await upsertRepo(db, { meta, requested, now: clock.now() });
  const attached = await attachRepoToRun(db, { runId: run.id, repoId: meta.id, now: clock.now() });
  if (attached.kind === 'duplicate') {
    log.info({ duplicateOfRunId: attached.duplicateOfRunId }, 'run superseded by an active run');
    return { status: 'superseded', duplicateOfRunId: attached.duplicateOfRunId };
  }

  const dir = repoDirFor(config.dataDir, meta.id);
  const gitOpts = { signal, timeoutMs: config.cloneTimeoutMs };
  await mkdir(dirname(dir), { recursive: true });
  if (await isBareRepo(dir)) {
    await ctx.progress({ done: 0, total: null, label: 'Fetching new commits' });
    await fetchDefaultBranch(git, dir, meta.defaultBranch, gitOpts);
  } else {
    await ctx.progress({ done: 0, total: null, label: 'Cloning the repository' });
    await cloneBare(git, { url: deps.cloneUrlFor(meta), dir }, gitOpts);
  }

  // Speeds up blame later; losing it only costs time.
  await writeCommitGraph(git, dir, { signal, timeoutMs: config.cloneTimeoutMs }).catch(
    (error: unknown) => {
      if (isAppError(error, 'ABORTED')) throw error;
      log.warn({ err: error }, 'could not write the commit-graph');
    },
  );

  const head = await headSha(git, dir, { signal });
  if (head === null) throw new AppError('REPO_EMPTY', 'repository has no commits');
  await updateRunFields(db, run.id, { headSha: head });
  log.info({ repoId: meta.id, sizeKb: meta.sizeKb }, 'repository ready');
  return { status: 'done' };
};
