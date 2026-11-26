import type { WorkerConfig } from '@shiplog/config';
import type { Clock, Logger } from '@shiplog/core';
import { closeDb, createDb, type Db } from '@shiplog/db';
import { getEtag } from '@shiplog/db/worker';
import { writeEtag } from '@shiplog/db/write';
import { createGitRunner, type GitRunner } from '@shiplog/git';
import {
  createGithubApi,
  createGovernor,
  type EtagCache,
  type GithubApi,
  type RepoRef,
} from '@shiplog/github';
import { createLlmProvider, type LlmProvider } from '@shiplog/llm';

/** Everything a stage may use. Built once per process in `createWorkerDeps` (ARCHITECTURE §4.3). */
export interface WorkerDeps {
  db: Db;
  git: GitRunner;
  github: GithubApi;
  /** Null when no provider is configured: summaries are skipped (ARCHITECTURE §8.1). */
  llm: LlmProvider | null;
  logger: Logger;
  clock: Clock;
  config: WorkerConfig;
  /** Where a repository is cloned from. Tests point it at a local server. */
  cloneUrlFor(repo: RepoRef): string;
}

export const systemClock: Clock = { now: () => new Date() };

/** Default wall-clock limit of one git invocation; clone and fetch pass their own. */
const GIT_TIMEOUT_MS = 120_000;

/** `http_etags` as the conditional-request cache of the GitHub client. */
export function createDbEtagCache(db: Db, clock: Clock): EtagCache {
  return {
    get: (key) => getEtag(db, key),
    set: (key, entry) => writeEtag(db, { key, entry, now: clock.now() }),
  };
}

export interface WorkerDepsOverrides {
  clock?: Clock;
  cloneUrlFor?: WorkerDeps['cloneUrlFor'];
  git?: GitRunner;
  github?: GithubApi;
  /** Replaces the provider built from the config; tests pass a fake or `null`. */
  llm?: LlmProvider | null;
}

/**
 * Composition root: one database pool, one GitHub client with one governor, and one git runner
 * per process. The token reaches git and Octokit only, through their constructors.
 */
export function createWorkerDeps(
  config: WorkerConfig,
  logger: Logger,
  env: Readonly<Record<string, string | undefined>>,
  overrides: WorkerDepsOverrides = {},
): WorkerDeps {
  const clock = overrides.clock ?? systemClock;
  const db = createDb(config.databaseUrl, { max: config.workerConcurrency + 4 });
  const github =
    overrides.github ??
    createGithubApi(
      { token: config.githubToken },
      {
        logger,
        clock,
        governor: createGovernor({ reserve: config.githubRateReserve, clock }),
        etagCache: createDbEtagCache(db, clock),
      },
    );
  const git =
    overrides.git ??
    createGitRunner({ token: config.githubToken, timeoutMs: GIT_TIMEOUT_MS, env, logger });
  const { llm: llmConfig } = config;
  const llm =
    overrides.llm !== undefined
      ? overrides.llm
      : createLlmProvider(llmConfig.provider === null ? null : llmConfig);
  // Which provider won the selection matrix (ARCHITECTURE §8.1); never the key.
  if (llm) {
    logger.info(
      { provider: llm.name, fastModel: llm.modelFor('fast'), smartModel: llm.modelFor('smart') },
      'summaries enabled',
    );
  } else {
    logger.info('summaries disabled: no provider configured');
  }
  return {
    db,
    git,
    github,
    llm,
    logger,
    clock,
    config,
    cloneUrlFor:
      overrides.cloneUrlFor ?? ((repo) => `https://github.com/${repo.owner}/${repo.name}.git`),
  };
}

export async function closeWorkerDeps(deps: WorkerDeps): Promise<void> {
  await closeDb(deps.db);
}
