import { realpathSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadWorkerConfig, type WorkerConfig } from '@shiplog/config';
import { type Clock, isAppError, parseRepoUrl, userMessage } from '@shiplog/core';
import { closeDb, createDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import { findRepoByName, getRepoRecord, getRunRecord } from '@shiplog/db/worker';
import { deleteRepo, deleteUnreferencedMergedPeople } from '@shiplog/db/write';
import { repoDirFor } from './stages/support';

/** Exit codes of the operator CLI. */
export const EXIT = {
  ok: 0,
  /** The command ran and failed (database, filesystem, capacity). */
  failure: 1,
  /** The command line is wrong: unknown command, missing or malformed argument. */
  usage: 2,
  /** The repository or run does not exist. */
  notFound: 3,
  /** The request conflicts with current state: an active run, an existing request. */
  conflict: 4,
} as const;

export const USAGE = `Usage: cli <command> [options]

Commands:
  repo:delete <owner/name> [--force]   Delete a repository: its bare clone first, then the
                                       database rows (runs, facts, run tables). Refuses while a
                                       run is queued or running unless --force; use --force only
                                       with the worker stopped, since a stage that is still
                                       running would fail on the missing clone and rows.
  run:full <owner/name>                Queue a full run (every commit and pull request is read
                                       again). The worker picks it up.
  run:status <id> [--json]             Show the status of a run.

Options:
  -h, --help                           Show this help.

Exit codes: 0 ok, 1 failed, 2 usage error, 3 not found, 4 conflict.
`;

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

/** What a command needs once its command line is known to be valid. */
export interface CliContext {
  db: Db;
  config: WorkerConfig;
  clock: Clock;
  io: CliIo;
  /** Removes a directory tree; replaceable so tests can make removal fail. Defaults to `rm -rf`. */
  removeDir?: (path: string) => Promise<void>;
}

/** A command whose arguments were checked; it only needs the context to run. */
type Executor = (ctx: CliContext) => Promise<number>;

/** A command line the CLI cannot act on; carries the message printed with the usage text. */
class UsageError extends Error {}

interface ParsedArgs {
  command: string | null;
  positional: string[];
  flags: Set<string>;
}

const FLAGS_BY_COMMAND: Record<string, readonly string[]> = {
  'repo:delete': ['--force'],
  'run:full': [],
  'run:status': ['--json'],
};

/** Splits `argv` (without the node and script paths) into a command, positionals and flags. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  // `pnpm run cli -- run:status <id>` passes the separator through.
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const positional: string[] = [];
  const flags = new Set<string>();
  let onlyPositional = false;
  for (const arg of args) {
    if (onlyPositional || !arg.startsWith('-')) positional.push(arg);
    else if (arg === '--') onlyPositional = true;
    else flags.add(arg);
  }
  const [command = null, ...rest] = positional;
  return { command, positional: rest, flags };
}

function expectArgs(parsed: ParsedArgs, what: string): string {
  const [first, ...extra] = parsed.positional;
  if (first === undefined) throw new UsageError(`${parsed.command} needs ${what}`);
  if (extra.length > 0) {
    throw new UsageError(`${parsed.command} takes one argument, got ${parsed.positional.length}`);
  }
  return first;
}

function parseRepoArg(text: string): { owner: string; name: string } {
  try {
    const { owner, name } = parseRepoUrl(text);
    return { owner, name };
  } catch (error) {
    if (isAppError(error, 'INVALID_REPO_URL')) {
      throw new UsageError(`"${text}" is not a repository; expected owner/name`);
    }
    throw error;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function when(date: Date | null): string {
  return date ? date.toISOString() : '-';
}

/** `rm -rf`: a missing directory is not an error. */
const removeTree = (path: string): Promise<void> => rm(path, { recursive: true, force: true });

function repoDeleteCommand(parsed: ParsedArgs): Executor {
  const target = parseRepoArg(expectArgs(parsed, '<owner/name>'));
  const force = parsed.flags.has('--force');
  return async ({ db, config, io, removeDir = removeTree }) => {
    const repo = await findRepoByName(db, target);
    if (!repo) {
      io.stderr(`No stored repository ${target.owner}/${target.name}.\n`);
      return EXIT.notFound;
    }
    const full = `${repo.owner}/${repo.name}`;
    const dir = repoDirFor(config.dataDir, repo.id);

    // The clone goes first, inside the transaction that holds the per-name locks and has checked
    // for active runs: if removing it fails, no row is deleted and the repository stays whole.
    let removalFailure: unknown = null;
    const result = await deleteRepo(db, {
      repoId: repo.id,
      force,
      beforeDelete: async () => {
        try {
          await removeDir(dir);
          // A clone that was interrupted leaves `<id>.git.tmp-*` next to it.
          const parent = dirname(dir);
          const leftovers = await readdir(parent).catch(() => [] as string[]);
          for (const name of leftovers.filter((n) => n.startsWith(`${basename(dir)}.tmp-`))) {
            await removeDir(`${parent}/${name}`);
          }
        } catch (error) {
          removalFailure = error;
          throw error;
        }
      },
    }).catch((error: unknown) => {
      if (removalFailure !== null) return null;
      throw error;
    });
    if (result === null) {
      const reason =
        removalFailure instanceof Error ? removalFailure.message : String(removalFailure);
      io.stderr(
        `Could not remove the clone at ${dir}: ${reason}. ` +
          'Nothing was deleted from the database; fix the problem and run the command again.\n',
      );
      return EXIT.failure;
    }
    if (result.kind === 'active') {
      const list = result.runs.map((run) => `${run.id} (${run.status})`).join(', ');
      io.stderr(
        `${full} has an active run: ${list}. Wait for it, or pass --force (with the worker stopped).\n`,
      );
      return EXIT.conflict;
    }

    // The merged people only this repository kept alive can go now.
    const people = await deleteUnreferencedMergedPeople(db);
    io.stdout(
      `Deleted ${full} (id ${repo.id}): ${result.runs} run(s) and all its data, ` +
        `${people} merged person row(s), and the clone at ${dir}.\n`,
    );
    return EXIT.ok;
  };
}

function runFullCommand(parsed: ParsedArgs): Executor {
  const target = parseRepoArg(expectArgs(parsed, '<owner/name>'));
  return async ({ db, config, clock, io }) => {
    try {
      const result = await requestAnalysis(db, {
        ...target,
        now: clock.now(),
        // The operator asked for it: no cooldown, but the capacity limit still protects the worker.
        cooldownMinutes: 0,
        maxActiveRuns: config.maxActiveRuns,
        kind: 'full',
      });
      if (result.kind === 'existing_active') {
        io.stderr(
          `${target.owner}/${target.name} already has an active run: ${result.runId}. ` +
            `Check it with: run:status ${result.runId}\n`,
        );
        return EXIT.conflict;
      }
      io.stdout(`Queued full run ${result.runId} for ${target.owner}/${target.name}.\n`);
      io.stdout('The worker starts it within a few seconds; follow it with: run:status <id>\n');
      return EXIT.ok;
    } catch (error) {
      if (isAppError(error, 'CAPACITY_EXCEEDED')) {
        io.stderr(
          `Not queued: ${userMessage('CAPACITY_EXCEEDED')} (limit ${config.maxActiveRuns}).\n`,
        );
        return EXIT.failure;
      }
      throw error;
    }
  };
}

function runStatusCommand(parsed: ParsedArgs): Executor {
  const id = expectArgs(parsed, '<run id>');
  if (!UUID_RE.test(id)) throw new UsageError(`"${id}" is not a run id (expected a UUID)`);
  const asJson = parsed.flags.has('--json');
  return async ({ db, io }) => {
    const run = await getRunRecord(db, id.toLowerCase());
    if (!run) {
      io.stderr(`No run ${id}.\n`);
      return EXIT.notFound;
    }
    const repo = run.repoId === null ? null : await getRepoRecord(db, run.repoId);
    const name = repo ? `${repo.owner}/${repo.name}` : `${run.requestedOwner}/${run.requestedName}`;
    const stages = Object.entries(run.stages).map(([stage, state]) => ({
      stage,
      status: state?.status ?? 'pending',
      attempts: state?.attempts ?? 0,
    }));
    if (asJson) {
      io.stdout(
        `${JSON.stringify({
          id: run.id,
          repository: name,
          repoId: run.repoId,
          kind: run.kind,
          status: run.status,
          stage: run.stage,
          progress: run.progress,
          stages,
          warnings: run.warnings.map((w) => w.code),
          errorCode: run.errorCode,
          errorMessage: run.errorMessage,
          headSha: run.headSha,
          fromSha: run.fromSha,
          baseRunId: run.baseRunId,
          createdAt: run.createdAt,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          waitingUntil: run.waitingUntil,
        })}\n`,
      );
      return EXIT.ok;
    }
    const lines = [
      `Run ${run.id}`,
      `  Repository: ${name}${repo ? ` (id ${repo.id})` : ''}`,
      `  Kind:       ${run.kind}${run.baseRunId ? ` (builds on ${run.baseRunId})` : ''}`,
      `  Status:     ${run.status}${run.stage ? ` (${run.stage})` : ''}`,
    ];
    if (run.progress) {
      const total = run.progress.total === null ? '' : ` of ${run.progress.total}`;
      lines.push(`  Progress:   ${run.progress.label}: ${run.progress.done}${total}`);
    }
    if (run.waitingUntil) lines.push(`  Waiting:    until ${when(run.waitingUntil)} (rate limit)`);
    lines.push(
      `  Created:    ${when(run.createdAt)}`,
      `  Started:    ${when(run.startedAt)}`,
      `  Finished:   ${when(run.finishedAt)}`,
      `  Commits:    ${run.fromSha ? `${run.fromSha.slice(0, 10)}..` : ''}${run.headSha ? run.headSha.slice(0, 10) : '-'}`,
      `  Stages:     ${stages.map((s) => `${s.stage} ${s.status}`).join(', ') || '-'}`,
      `  Warnings:   ${run.warnings.map((w) => w.code).join(', ') || '-'}`,
    );
    if (run.errorCode) lines.push(`  Error:      ${run.errorCode}: ${run.errorMessage ?? ''}`);
    io.stdout(`${lines.join('\n')}\n`);
    return EXIT.ok;
  };
}

const COMMANDS: Record<string, (parsed: ParsedArgs) => Executor> = {
  'repo:delete': repoDeleteCommand,
  'run:full': runFullCommand,
  'run:status': runStatusCommand,
};

/**
 * Runs one CLI command line and returns its exit code. The command line is checked first, so a
 * usage mistake (exit 2) needs no configuration or database; `loadContext` is only called for a
 * valid command. Everything a command needs comes in through the context, so the command table is
 * testable without a process, and `main` is the only caller that touches `process`.
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo,
  loadContext: () => Promise<Omit<CliContext, 'io'>>,
): Promise<number> {
  const parsed = parseArgs(argv);
  try {
    if (parsed.flags.has('-h') || parsed.flags.has('--help') || parsed.command === 'help') {
      io.stdout(USAGE);
      return EXIT.ok;
    }
    if (parsed.command === null) throw new UsageError('no command given');
    const prepare = COMMANDS[parsed.command];
    if (!prepare) throw new UsageError(`unknown command "${parsed.command}"`);
    const allowed = FLAGS_BY_COMMAND[parsed.command] ?? [];
    const unknown = [...parsed.flags].find((flag) => !allowed.includes(flag));
    if (unknown) throw new UsageError(`${parsed.command} does not take ${unknown}`);
    const execute = prepare(parsed);
    return await execute({ ...(await loadContext()), io });
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`${error.message}\n\n${USAGE}`);
      return EXIT.usage;
    }
    io.stderr(`Failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.failure;
  }
}

async function main(): Promise<number> {
  const io: CliIo = {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  };
  let db: Db | null = null;
  try {
    return await runCli(process.argv.slice(2), io, async () => {
      const config = loadWorkerConfig(process.env);
      db = createDb(config.databaseUrl, { max: 2 });
      return { db, config, clock: { now: () => new Date() } };
    });
  } finally {
    if (db) await closeDb(db);
  }
}

// Runs only when this file is the program (`tsx src/cli.ts`, `node dist/cli.mjs`), not when a test
// imports `runCli`.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(EXIT.failure);
    },
  );
}
