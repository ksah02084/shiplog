import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { AppError, type Logger } from '@shiplog/core';
import type { GitOptions } from './options';
import { scrubSecrets } from './scrub';

const STDERR_LIMIT_BYTES = 64 * 1024;
const DEFAULT_KILL_GRACE_MS = 5_000;
const DEFAULT_AUTH_SCOPE = 'https://github.com/';
const DEFAULT_PROTOCOLS: readonly string[] = ['https'];
const PROTOCOL_NAME_RE = /^[a-z][a-z0-9+.-]*$/;
// Only these variables are forwarded from the caller's environment, so secrets such as API keys
// never reach a process that parses untrusted repositories.
const FORWARDED_ENV = [
  'PATH',
  'TMPDIR',
  'SYSTEMROOT',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
] as const;

type StdinChunk = string | Uint8Array;

export interface RunGitOptions extends GitOptions {
  cwd?: string;
  /** Data piped to git's stdin, written with backpressure while stdout is being read. */
  stdin?: Iterable<StdinChunk> | AsyncIterable<StdinChunk>;
}

export interface GitRunner {
  /** Streams stdout; throws `GIT_FAILED`, `GIT_TIMEOUT` or `ABORTED` once the stream ends. */
  run(args: string[], opts: RunGitOptions): AsyncIterable<Buffer>;
  /** Collects stdout as lossy UTF-8. */
  runToString(args: string[], opts: RunGitOptions): Promise<string>;
}

export interface GitRunnerConfig {
  /** Access token; sent as an http extraheader through the environment, never in argv. */
  token?: string;
  /** Default wall-clock limit per git invocation (not applied when a call sets `idleTimeoutMs`). */
  timeoutMs: number;
  /** Host prefix the token is scoped to. Defaults to `https://github.com/`. */
  authScope?: string;
  /** Transports git may use; everything else is refused. Defaults to `['https']`. */
  protocols?: readonly string[];
  /** Environment to forward from (e.g. `process.env` from the composition root); allowlisted. */
  env?: Readonly<Record<string, string | undefined>>;
  /** SIGTERM to SIGKILL grace period. Defaults to 5 s. */
  killGraceMs?: number;
  logger?: Logger;
}

/**
 * Flags placed before the subcommand: no hooks, no transports except `protocols`, no fsmonitor.
 *
 * `core.fsmonitor=false` is read as a hook path on git 2.32 to 2.35, which is harmless here: the
 * repositories are bare, so no index is ever refreshed.
 */
export function globalGitArgs(protocols: readonly string[] = DEFAULT_PROTOCOLS): string[] {
  const args = [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.file.allow=never',
    '-c',
    'core.fsmonitor=false',
  ];
  for (const name of protocols) {
    if (!PROTOCOL_NAME_RE.test(name)) {
      throw new AppError('CONFIG_INVALID', `invalid git protocol name: ${name}`);
    }
    args.push('-c', `protocol.${name}.allow=always`);
  }
  return args;
}

/**
 * Builds the environment for one git process. Exported for tests.
 *
 * User and system config are disabled, so git's `safe.directory` check (which only honours those
 * and the command line) applies as-is: a repository owned by another user is refused with
 * `GIT_FAILED`. The data directory must belong to the user running the worker.
 */
export function buildGitEnv(cfg: GitRunnerConfig): Record<string, string> {
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    LC_ALL: 'C',
  };
  for (const key of FORWARDED_ENV) {
    const value = cfg.env?.[key];
    if (value !== undefined) env[key] = value;
  }
  if (cfg.token) {
    const credentials = Buffer.from(`x-access-token:${cfg.token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = `http.${cfg.authScope ?? DEFAULT_AUTH_SCOPE}.extraheader`;
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${credentials}`;
  }
  return env;
}

/** Creates a runner that spawns `git` without a shell (ADR 0002, ARCHITECTURE §10). */
export function createGitRunner(cfg: GitRunnerConfig): GitRunner {
  const env = buildGitEnv(cfg);
  const prefix = globalGitArgs(cfg.protocols);
  const secrets = cfg.token
    ? [cfg.token, Buffer.from(`x-access-token:${cfg.token}`).toString('base64')]
    : [];

  function run(args: string[], opts: RunGitOptions): AsyncIterable<Buffer> {
    return runProcess({ cfg, env, prefix, secrets, args, opts });
  }

  async function runToString(args: string[], opts: RunGitOptions): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of run(args, opts)) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  }

  return { run, runToString };
}

interface ProcessInput {
  cfg: GitRunnerConfig;
  env: Record<string, string>;
  prefix: string[];
  secrets: readonly string[];
  args: string[];
  opts: RunGitOptions;
}

type StopReason = 'timeout' | 'idle' | 'abort';

interface ExitStatus {
  code: number | null;
  signal: NodeJS.Signals | null;
  spawnError?: Error;
}

async function* runProcess(input: ProcessInput): AsyncGenerator<Buffer> {
  const { cfg, env, prefix, secrets, args, opts } = input;
  const { signal, idleTimeoutMs } = opts;
  if (signal.aborted) throw new AppError('ABORTED', 'git aborted before start');

  const startedAt = Date.now();
  const graceMs = cfg.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const subcommand = args[0] ?? '';
  // `detached` puts git in its own process group so helpers (git-remote-https, ssh) die with it.
  const child = spawn('git', [...prefix, ...args], {
    cwd: opts.cwd,
    env,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const stderr = collectTail(child.stderr, STDERR_LIMIT_BYTES);
  // Stream errors surface through the exit status (or the stdout iterator below).
  child.stdin.on('error', () => {});
  child.stdout.on('error', () => {});

  // 'close' (not 'exit') so that all output has been delivered before the status is judged.
  const exited = new Promise<ExitStatus>((resolve) => {
    child.once('error', (spawnError) => resolve({ code: null, signal: null, spawnError }));
    child.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }));
  });

  let reason: StopReason | null = null;
  let killTimer: NodeJS.Timeout | undefined;
  const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null;
  const terminate = (why: StopReason | 'cleanup'): void => {
    // A timer that fires after git has finished must not turn a success into an error.
    if (hasExited()) return;
    if (why !== 'cleanup') reason ??= why;
    killTree(child, 'SIGTERM');
    killTimer ??= setTimeout(() => killTree(child, 'SIGKILL'), graceMs);
    killTimer.unref();
  };

  const wallMs = opts.timeoutMs ?? (idleTimeoutMs === undefined ? cfg.timeoutMs : undefined);
  const wallTimer =
    wallMs === undefined ? undefined : setTimeout(() => terminate('timeout'), wallMs);
  let idleTimer: NodeJS.Timeout | undefined;
  // Armed only while we wait for git, so time spent by the consumer never counts as idle.
  const armIdle = (): void => {
    if (idleTimeoutMs !== undefined) idleTimer = setTimeout(() => terminate('idle'), idleTimeoutMs);
  };
  const disarmIdle = (): void => clearTimeout(idleTimer);
  const onAbort = (): void => terminate('abort');
  signal.addEventListener('abort', onAbort, { once: true });

  const feedFailure = feedStdin(child, opts.stdin, () => terminate('cleanup'));
  const chunks = child.stdout[Symbol.asyncIterator]();
  let completed = false;

  try {
    for (;;) {
      armIdle();
      let step: IteratorResult<unknown>;
      try {
        step = await chunks.next();
      } catch (error) {
        // Killing the process destroys the pipe; the stop reason explains it better.
        if (reason === null)
          throw new AppError('GIT_FAILED', `git ${subcommand} output stream failed`, {
            cause: error,
          });
        break;
      } finally {
        disarmIdle();
      }
      if (step.done) break;
      yield step.value as Buffer;
    }
    const status = await exited;
    completed = true;
    throwIfFailed({
      status,
      reason,
      feedError: await feedFailure,
      secrets,
      args,
      stderr: stderr.text(),
      timeoutMs: wallMs,
      idleTimeoutMs,
    });
    cfg.logger?.debug(
      { subcommand, durationMs: Date.now() - startedAt, exitCode: status.code },
      'git finished',
    );
  } finally {
    clearTimeout(wallTimer);
    disarmIdle();
    signal.removeEventListener('abort', onAbort);
    if (!completed) {
      // Consumer stopped early or the stream failed: make sure no process outlives the call.
      terminate('cleanup');
      child.stdout.destroy();
      await exited;
    }
    clearTimeout(killTimer);
  }
}

function killTree(child: ChildProcess, sig: NodeJS.Signals): void {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch {
    // The process already exited between the check and the kill; nothing to clean up.
  }
}

/** Keeps the last `limit` bytes of a stream and remembers whether anything was dropped. */
function collectTail(stream: NodeJS.ReadableStream, limit: number) {
  let tail: Buffer = Buffer.alloc(0);
  let truncated = false;
  stream.on('data', (chunk: Buffer) => {
    tail = Buffer.concat([tail, chunk]);
    if (tail.length > limit) {
      tail = tail.subarray(-limit);
      truncated = true;
    }
  });
  stream.on('error', () => {});
  return {
    /** Text with the cut-off first line dropped, so a secret cannot be split by the truncation. */
    text(): string {
      const text = tail.toString('utf8');
      if (!truncated) return text;
      const newline = text.indexOf('\n');
      return newline === -1 ? '' : text.slice(newline + 1);
    },
  };
}

/** Pipes `input` into git's stdin with backpressure. Resolves with a failure instead of throwing. */
async function feedStdin(
  child: ChildProcess,
  input: RunGitOptions['stdin'],
  onFailure: () => void,
): Promise<unknown> {
  const stdin = child.stdin;
  if (!stdin) return undefined;
  const closed = new AbortController();
  stdin.once('close', () => closed.abort());
  try {
    if (input !== undefined) {
      for await (const chunk of input) {
        if (stdin.destroyed) break;
        if (!stdin.write(chunk) && !(await drained(stdin, closed.signal))) break;
      }
    }
    stdin.end();
    return undefined;
  } catch (error) {
    onFailure();
    return error;
  }
}

/** False when the stream closed or failed first; the exit status then reports the cause. */
async function drained(stdin: NodeJS.WritableStream, closed: AbortSignal): Promise<boolean> {
  try {
    await once(stdin, 'drain', { signal: closed });
    return true;
  } catch {
    return false;
  }
}

interface FailureInput {
  status: ExitStatus;
  reason: StopReason | null;
  feedError: unknown;
  secrets: readonly string[];
  args: string[];
  stderr: string;
  timeoutMs: number | undefined;
  idleTimeoutMs: number | undefined;
}

function throwIfFailed(input: FailureInput): void {
  const { status, reason, feedError, secrets, args, stderr, timeoutMs, idleTimeoutMs } = input;
  const details = {
    args: args.map((arg) => scrubSecrets(arg, secrets)),
    exitCode: status.code,
    signal: status.signal,
    stderr: scrubSecrets(stderr, secrets),
  };
  if (reason === 'abort') throw new AppError('ABORTED', 'git aborted', { details });
  if (reason === 'timeout') {
    throw new AppError('GIT_TIMEOUT', `git ${args[0] ?? ''} timed out after ${timeoutMs} ms`, {
      details: { ...details, timeoutMs },
    });
  }
  if (reason === 'idle') {
    throw new AppError('GIT_TIMEOUT', `git ${args[0] ?? ''} was silent for ${idleTimeoutMs} ms`, {
      details: { ...details, idleTimeoutMs },
    });
  }
  if (status.spawnError) {
    throw new AppError('GIT_FAILED', 'could not start git', { cause: status.spawnError, details });
  }
  if (feedError instanceof AppError) throw feedError;
  if (feedError !== undefined) {
    throw new AppError('GIT_FAILED', 'could not write to git stdin', { cause: feedError, details });
  }
  if (status.code !== 0) {
    const how = status.code === null ? `signal ${status.signal}` : `exit code ${status.code}`;
    throw new AppError('GIT_FAILED', `git ${args[0] ?? ''} failed with ${how}`, { details });
  }
}
