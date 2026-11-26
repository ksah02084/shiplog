import { loadWorkerConfig } from '@shiplog/config';
import type { Clock } from '@shiplog/core';
import { closeDb } from '@shiplog/db';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRepoRecord, getRunRecord } from '@shiplog/db/worker';
import type { GitRunner } from '@shiplog/git';
import { createSilentLogger } from '@shiplog/github/testing';
import type { WorkerDeps } from '../src/deps';
import { aggregating } from '../src/stages/aggregating';
import { findSyntheticRepo, generateSyntheticRepo } from './synthetic-repo';

// Manual benchmark of the `aggregating` stage on a synthetic repository (ROADMAP Task 8):
//
//   pnpm --filter @shiplog/worker bench:aggregate -- --commits 300000 --people 2000 --prs 20000
//
// `--reuse` runs the stage again on the data of the previous invocation instead of regenerating it.
//
// Runs against the test database (TEST_DATABASE_URL, default shiplog_test), which it empties first.
// Git is replaced by a stub that serves the HEAD tree, so no repository is needed. The stage
// is run on its own: facts are generated directly in Postgres. Prints timings and peak RSS.

function argument(name: string, fallback: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at === -1 ? undefined : Number(process.argv[at + 1]);
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

const out = (line: string) => process.stdout.write(`${line}\n`);
const seconds = (since: number) => Math.round((Date.now() - since) / 100) / 10;
const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));

process.env.TEST_DATABASE_URL ??= 'postgres://shiplog:shiplog@localhost:5432/shiplog_test';

const commits = argument('commits', 20_000);
const people = argument('people', 500);
const prs = argument('prs', 1_300);

const db = await setupTestDb();
const reused = process.argv.includes('--reuse') ? await findSyntheticRepo(db) : null;
const startedGenerating = Date.now();
if (!reused) {
  await resetDb(db);
  out(`generating ${commits} commits, ${people} people, ${prs} PRs ...`);
}
const synthetic = reused ?? (await generateSyntheticRepo(db, { commits, people, prs }));
if (!reused) out(`generated in ${seconds(startedGenerating)} s`);

// Serves the HEAD tree; every other object (only `.gitattributes`) is reported missing.
const respond = (args: string[]): Buffer =>
  args[0] === 'ls-tree' ? synthetic.lsTree : Buffer.from('HEAD:.gitattributes missing\n');
const git: GitRunner = {
  async *run(args) {
    yield respond(args);
  },
  async runToString(args) {
    return respond(args).toString('utf8');
  },
};
const clock: Clock = { now: () => new Date() };
const config = loadWorkerConfig({
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  REDIS_URL: 'redis://localhost:6379',
  GITHUB_TOKEN: 'bench-token',
  EMAIL_HMAC_KEY: 'bench-hmac-key-bench-hmac-key-bench',
  DATA_DIR: '/tmp/shiplog-bench',
});
const deps = { db, git, logger: createSilentLogger(), clock, config } as unknown as WorkerDeps;
const run = await getRunRecord(db, synthetic.runId);
const repo = await getRepoRecord(db, synthetic.repoId);
if (!run || !repo) throw new Error('synthetic run missing');

let peakRss = 0;
const sampler = setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 250);
const started = Date.now();
const outcome = await aggregating({
  run,
  repo,
  deps,
  log: deps.logger,
  progress: async ({ done, label }) => {
    if (done % 10_000 < 500) {
      out(`${seconds(started)} s  ${label}: ${done}  rss ${mb(process.memoryUsage().rss)} MB`);
    }
  },
  signal: new AbortController().signal,
  attempt: 1,
  maxAttempts: 5,
});
clearInterval(sampler);
peakRss = Math.max(peakRss, process.memoryUsage().rss);
out(
  JSON.stringify({
    commits,
    people,
    prs,
    headFiles: synthetic.headFileCount,
    outcome: outcome.status,
    aggregateSeconds: seconds(started),
    peakRssMb: mb(peakRss),
  }),
);
await closeDb(db);
