import type { Clock } from '@shiplog/core';
import type { Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import { getRunRecord } from '@shiplog/db/worker';
import { claimQueuedRuns } from '@shiplog/db/write';
import type { GitRunner } from '@shiplog/git';
import type { FixtureRepo } from '@shiplog/git/testing';
import type { GithubApi } from '@shiplog/github';
import type { WorkerDeps } from '../../src/deps';
import { driveRun } from './drive';

/** A `GithubApi` whose backing implementation a test swaps between runs (state A, then state B). */
export interface SwitchableGithub extends GithubApi {
  use(api: GithubApi): void;
}

export function switchableGithub(initial: GithubApi): SwitchableGithub {
  let current = initial;
  return {
    use(api) {
      current = api;
    },
    graphql: (query, vars, schema, opts) => current.graphql(query, vars, schema, opts),
    rest: (route, params, schema, opts) => current.rest(route, params, schema, opts),
  };
}

/** What `logCommits` was asked to read: a revision range, or exactly these shas. */
export type LogSelection = { range: string } | { shas: string[] };

export interface GitSpy extends GitRunner {
  /** Path of every `git blame` started. */
  blames: string[];
  /** Selection of every history walk with numstat (`logCommits`). */
  logs: LogSelection[];
  reset(): void;
}

async function* recording(
  source: AsyncIterable<string | Uint8Array>,
  into: string[],
): AsyncGenerator<string | Uint8Array> {
  for await (const chunk of source) {
    into.push(...String(chunk).split('\n').filter(Boolean));
    yield chunk;
  }
}

/** Wraps a git runner to record blame calls and `logCommits` selections. */
export function spyOnGit(base: GitRunner): GitSpy {
  const spy: GitSpy = {
    blames: [],
    logs: [],
    reset() {
      spy.blames.length = 0;
      spy.logs.length = 0;
    },
    async *run(args, opts) {
      if (args[0] === 'blame') spy.blames.push(args[args.length - 1] as string);
      let runOpts = opts;
      if (args[0] === 'log' && args.includes('--numstat')) {
        if (args.includes('--no-walk')) {
          const shas: string[] = [];
          spy.logs.push({ shas });
          if (opts.stdin) runOpts = { ...opts, stdin: recording(toAsync(opts.stdin), shas) };
        } else {
          spy.logs.push({ range: args[args.length - 2] as string });
        }
      }
      yield* base.run(args, runOpts);
    },
    runToString: (args, opts) => base.runToString(args, opts),
  };
  return spy;
}

async function* toAsync<T>(items: Iterable<T> | AsyncIterable<T>): AsyncGenerator<T> {
  for await (const item of items) yield item;
}

export interface Requested {
  runId: string;
  kind: 'full' | 'incremental';
}

/** What the dispatcher does for a request: insert a queued run (kind chosen like the web app) and claim it. */
export async function startRun(
  db: Db,
  input: { owner: string; name: string; at: Date; kind?: 'auto' | 'full' },
): Promise<Requested> {
  const { runId } = await requestAnalysis(db, {
    owner: input.owner,
    name: input.name,
    now: input.at,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
    kind: input.kind ?? 'auto',
  });
  await claimQueuedRuns(db, { limit: 10, now: input.at });
  const run = await getRunRecord(db, runId);
  return { runId, kind: run?.kind ?? 'full' };
}

/** Requests a run and drives it through every stage; throws when it does not end live. */
export async function analyze(
  deps: WorkerDeps,
  input: { owner: string; name: string; kind?: 'auto' | 'full' },
): Promise<Requested & { warnings: string[] }> {
  const requested = await startRun(deps.db, { ...input, at: deps.clock.now() });
  const result = await driveRun(deps, requested.runId);
  if (result.terminalError) throw result.terminalError;
  const run = await getRunRecord(deps.db, requested.runId);
  if (run?.status !== 'ready' && run?.status !== 'partial') {
    throw new Error(`run ended ${run?.status}`);
  }
  return { ...requested, warnings: run.warnings.map((w) => w.code) };
}

/** A clock a test advances between runs. */
export interface MutableClock extends Clock {
  set(at: Date): void;
}

export function mutableClock(start: Date): MutableClock {
  let at = start;
  return {
    now: () => at,
    set: (next) => {
      at = next;
    },
  };
}

export type { FixtureRepo };
