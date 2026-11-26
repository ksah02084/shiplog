// Manual benchmark of incremental refresh on a large history (ROADMAP Task 16): a 20,000-commit
// repository analyzed in full, refreshed unchanged, then refreshed after a few new commits. It
// only runs when `SHIPLOG_BENCH=1` and writes the timings to `SHIPLOG_BENCH_LOG` (default
// /tmp/shiplog-bench-incremental.log):
//
//   SHIPLOG_BENCH=1 pnpm vitest run --project integration apps/worker/test/bench-incremental.int.test.ts

import { execFile } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { closeDb, type Db } from '@shiplog/db';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { createLargeHistory, type FixtureRepo, type LargeHistory } from '@shiplog/git/testing';
import { createFakeGithubApi } from '@shiplog/github/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { STAGE_FNS } from '../src/pipeline/stages';
import type { StageContext } from '../src/pipeline/types';
import { driveRun } from './helpers/drive';
import { createTestEnv } from './helpers/env';
import { mutableClock, spyOnGit, startRun } from './helpers/incremental';

const execFileAsync = promisify(execFile);
const COMMITS = Number(process.env.SHIPLOG_BENCH_COMMITS ?? 20_000);
const LOG = process.env.SHIPLOG_BENCH_LOG ?? '/tmp/shiplog-bench-incremental.log';
const REPO = { id: 9300, nodeId: 'R_9300', owner: 'bench', name: 'large' };

let db: Db;
let history: LargeHistory | null = null;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await history?.dispose();
  await closeDb(db);
});

const gitEnv = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Bulk',
  GIT_AUTHOR_EMAIL: 'bulk@example.com',
  GIT_COMMITTER_NAME: 'Bulk',
  GIT_COMMITTER_EMAIL: 'bulk@example.com',
};

describe.runIf(process.env.SHIPLOG_BENCH === '1')(
  'incremental refresh of a large repository',
  () => {
    test(`${COMMITS} commits: full, unchanged refresh, refresh after 3 new commits`, {
      timeout: 1_800_000,
    }, async () => {
      writeFileSync(LOG, `commits ${COMMITS}\n`);
      const note = (line: string) => appendFileSync(LOG, `${line}\n`);

      const t = Date.now();
      history = await createLargeHistory(COMMITS);
      note(`build fixture ${Date.now() - t} ms`);
      const dir = history.dir;
      const git = (args: string[]) => execFileAsync('git', args, { cwd: dir, env: gitEnv });
      await git(['reset', '--hard', '--quiet']);
      const fixture = {
        dir,
        git: async (args: string[]) => (await git(args)).stdout,
      } as unknown as FixtureRepo;

      await resetDb(db);
      const clock = mutableClock(new Date('2026-03-01T12:00:00Z'));
      const env = await createTestEnv({
        db,
        github: createFakeGithubApi({ repo: REPO }),
        clock,
      });
      try {
        await env.serve(fixture, REPO.owner, REPO.name);
        const spy = spyOnGit(env.deps.git);
        const deps = { ...env.deps, git: spy };

        async function measure(label: string): Promise<number> {
          const stages: string[] = [];
          const wrapped = Object.fromEntries(
            Object.entries(STAGE_FNS).map(([name, fn]) => [
              name,
              async (ctx: StageContext) => {
                const started = Date.now();
                const outcome = await fn(ctx);
                stages.push(`${name} ${Date.now() - started} ms`);
                return outcome;
              },
            ]),
          );
          const started = Date.now();
          const requested = await startRun(db, { ...REPO, at: clock.now() });
          const result = await driveRun(deps, requested.runId, { stages: wrapped as never });
          expect(result.terminalError).toBeNull();
          const total = Date.now() - started;
          note(`${label} (${requested.kind}): ${total} ms; ${stages.join('; ')}`);
          note(
            `  blames ${spy.blames.length}; history walks ${JSON.stringify(spy.logs).slice(0, 120)}`,
          );
          return total;
        }

        const full = await measure('full run');
        spy.reset();
        clock.set(new Date('2026-03-02T12:00:00Z'));
        const unchanged = await measure('unchanged refresh');
        expect(spy.logs).toEqual([]);
        expect(spy.blames).toEqual([]);

        for (const n of [1, 2, 3]) {
          await execFileAsync('sh', ['-c', `printf 'new ${n}\\n' > src/file-${n}.ts`], {
            cwd: dir,
          });
        }
        await git(['add', '-A']);
        await git(['commit', '--quiet', '-m', 'feat: three small changes']);
        await env.serve(fixture, REPO.owner, REPO.name);
        spy.reset();
        clock.set(new Date('2026-03-03T12:00:00Z'));
        const refreshed = await measure('refresh after new commits');
        expect(spy.logs).toHaveLength(1);
        note(
          `ratio unchanged/full ${(unchanged / full).toFixed(3)}; new/full ${(refreshed / full).toFixed(3)}`,
        );
      } finally {
        await env.close();
      }
    });
  },
);
