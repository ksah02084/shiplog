import { availableParallelism } from 'node:os';
import { z } from 'zod';
import { llmEnvShape, refineLlmSelection, toLlmConfig } from './llm';
import {
  boolVar,
  type Env,
  intVar,
  parseConfig,
  requiredString,
  sharedEnvShape,
  urlVar,
} from './shared';

/** One core stays free for the worker and git's own helpers; blame is CPU-bound. */
const DEFAULT_BLAME_CONCURRENCY = Math.max(1, Math.min(8, availableParallelism() - 1));

const WorkerEnvSchema = z
  .object({
    ...sharedEnvShape,
    REDIS_URL: requiredString().pipe(urlVar(/^rediss?$/, 'redis')),
    GITHUB_TOKEN: requiredString(),
    EMAIL_HMAC_KEY: requiredString().pipe(z.string().min(32, 'must be at least 32 characters')),
    DATA_DIR: z.string().default('.data'),
    WORKER_CONCURRENCY: intVar(2, 1, 64),
    ALLOW_PRIVATE_REPOS: boolVar(false),
    MAX_REPO_SIZE_MB: intVar(2048, 1),
    MAX_COMMITS: intVar(300_000, 1),
    MAX_PRS: intVar(20_000, 1),
    BLAME_MAX_FILES: intVar(20_000, 1),
    BLAME_MAX_LINES: intVar(3_000_000, 1),
    BLAME_CONCURRENCY: intVar(DEFAULT_BLAME_CONCURRENCY, 1, 64),
    BLAME_FILE_TIMEOUT_MS: intVar(30_000, 1),
    BLAME_STAGE_BUDGET_MS: intVar(2_700_000, 1),
    CLONE_TIMEOUT_MS: intVar(1_800_000, 1),
    GITHUB_RATE_RESERVE: intVar(250, 0),
    // At least the current run and the previous one (ARCHITECTURE §6).
    RUN_RETENTION: intVar(2, 2),
    REFRESH_INTERVAL_HOURS: intVar(0, 0),
    // The scheduled refresh requests runs like the web app does, so it honors the same limits.
    REFRESH_COOLDOWN_MINUTES: intVar(60, 0),
    MAX_ACTIVE_RUNS: intVar(20, 1),
    ...llmEnvShape,
  })
  .superRefine(refineLlmSelection)
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    githubToken: env.GITHUB_TOKEN,
    emailHmacKey: env.EMAIL_HMAC_KEY,
    dataDir: env.DATA_DIR,
    workerConcurrency: env.WORKER_CONCURRENCY,
    allowPrivateRepos: env.ALLOW_PRIVATE_REPOS,
    maxRepoSizeMb: env.MAX_REPO_SIZE_MB,
    maxCommits: env.MAX_COMMITS,
    maxPrs: env.MAX_PRS,
    blameMaxFiles: env.BLAME_MAX_FILES,
    blameMaxLines: env.BLAME_MAX_LINES,
    blameConcurrency: env.BLAME_CONCURRENCY,
    blameFileTimeoutMs: env.BLAME_FILE_TIMEOUT_MS,
    blameStageBudgetMs: env.BLAME_STAGE_BUDGET_MS,
    cloneTimeoutMs: env.CLONE_TIMEOUT_MS,
    githubRateReserve: env.GITHUB_RATE_RESERVE,
    runRetention: env.RUN_RETENTION,
    refreshIntervalHours: env.REFRESH_INTERVAL_HOURS,
    refreshCooldownMinutes: env.REFRESH_COOLDOWN_MINUTES,
    maxActiveRuns: env.MAX_ACTIVE_RUNS,
    llm: toLlmConfig(env),
  }));

export type WorkerConfig = ReturnType<typeof loadWorkerConfig>;

/** Validates the worker environment. Throws `CONFIG_INVALID` listing every problem. */
export function loadWorkerConfig(env: Env) {
  return parseConfig(WorkerEnvSchema, env);
}
