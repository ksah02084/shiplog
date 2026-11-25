import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AppError, isAppError } from '@shiplog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildGitEnv, createGitRunner, globalGitArgs } from './run-git';
import { createFakeGit, type FakeGit } from './testing/fake-git';

const TOKEN = 'ghp_SuperSecretToken123';
const signal = new AbortController().signal;
const opts = { signal };

let work: string;
let fake: FakeGit | undefined;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'shiplog-run-git-'));
});

afterEach(async () => {
  await fake?.dispose();
  fake = undefined;
  await rm(work, { recursive: true, force: true });
});

async function useFake(script: string): Promise<FakeGit> {
  fake = await createFakeGit(script);
  return fake;
}

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

async function readPid(): Promise<number> {
  return Number((await readFile(join(work, 'pid'), 'utf8')).trim());
}

describe('buildGitEnv', () => {
  it('disables prompts and user config, and forwards only allowlisted variables', () => {
    const env = buildGitEnv({
      timeoutMs: 1,
      env: {
        PATH: '/bin',
        HOME: '/home/me',
        GITHUB_TOKEN: 'leak',
        EMAIL_HMAC_KEY: 'leak',
        HTTPS_PROXY: 'http://proxy:3128',
        https_proxy: 'http://proxy:3128',
        NO_PROXY: 'localhost',
        SSL_CERT_FILE: '/etc/ca.pem',
        SSL_CERT_DIR: '/etc/certs',
      },
    });
    expect(env).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      LC_ALL: 'C',
      PATH: '/bin',
      HTTPS_PROXY: 'http://proxy:3128',
      https_proxy: 'http://proxy:3128',
      NO_PROXY: 'localhost',
      SSL_CERT_FILE: '/etc/ca.pem',
      SSL_CERT_DIR: '/etc/certs',
    });
  });

  it('passes the token as a scoped extraheader through GIT_CONFIG_*', () => {
    const env = buildGitEnv({ timeoutMs: 1, token: TOKEN });
    const credentials = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    expect(env.GIT_CONFIG_COUNT).toBe('1');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader');
    expect(env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${credentials}`);
    expect(Object.values(env)).not.toContain(TOKEN);
  });

  it('allows scoping the token to another host', () => {
    const env = buildGitEnv({ timeoutMs: 1, token: TOKEN, authScope: 'http://127.0.0.1:1/' });
    expect(env.GIT_CONFIG_KEY_0).toBe('http.http://127.0.0.1:1/.extraheader');
  });
});

describe('globalGitArgs', () => {
  it('refuses every transport except https by default', () => {
    expect(globalGitArgs()).toEqual([
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.file.allow=never',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'protocol.https.allow=always',
    ]);
  });

  it('allows exactly the configured protocols', () => {
    const args = globalGitArgs(['http', 'ssh']).join(' ');
    expect(args).toContain('protocol.http.allow=always');
    expect(args).toContain('protocol.ssh.allow=always');
    expect(args).not.toContain('protocol.https.allow');
  });

  it('rejects protocol names that could smuggle config', () => {
    expect(() => globalGitArgs(['https.allow=always -c x'])).toThrow(/invalid git protocol/);
  });
});

describe('createGitRunner', () => {
  it('runs without a shell, prefixes the hardening flags, and never puts the token in argv', async () => {
    const { env } = await useFake(
      `printf '%s\\n' "$@" > '${work}/argv'\nenv > '${work}/env'\necho ok`,
    );
    const git = createGitRunner({ timeoutMs: 5_000, token: TOKEN, env });
    const args = ['log', '$(touch pwned)', '; echo hi', '--end-of-options'];
    expect(await git.runToString(args, opts)).toBe('ok\n');

    const argv = (await readFile(join(work, 'argv'), 'utf8')).trimEnd().split('\n');
    const prefix = globalGitArgs();
    expect(argv.slice(0, prefix.length)).toEqual(prefix);
    expect(argv.slice(prefix.length)).toEqual(args);
    expect(argv.join(' ')).not.toContain(TOKEN);
    expect(existsSync(join(work, 'pwned'))).toBe(false);

    const childEnv = await readFile(join(work, 'env'), 'utf8');
    expect(childEnv).toContain('GIT_TERMINAL_PROMPT=0');
    expect(childEnv).toContain('GIT_CONFIG_KEY_0=http.https://github.com/.extraheader');
    expect(childEnv).not.toContain(TOKEN);
  });

  it('streams stdout as it arrives', async () => {
    const { env } = await useFake('echo one; sleep 0.2; echo two');
    const git = createGitRunner({ timeoutMs: 5_000, env });
    const seen: string[] = [];
    for await (const chunk of git.run(['x'], opts)) seen.push(chunk.toString());
    expect(seen.join('')).toBe('one\ntwo\n');
    expect(seen.length).toBeGreaterThan(1);
  });

  it('feeds stdin and runs in the requested cwd', async () => {
    const { env } = await useFake('pwd; cat');
    const git = createGitRunner({ timeoutMs: 5_000, env });
    async function* input() {
      yield 'a\n';
      yield Buffer.from('b\n');
    }
    const out = await git.runToString(['x'], { ...opts, cwd: work, stdin: input() });
    expect(out.endsWith('\na\nb\n')).toBe(true);
    expect(out.split('\n')[0]).toMatch(/shiplog-run-git-/);
  });

  it('pushes 150k stdin items with backpressure and no listener-leak warning', async () => {
    const { env } = await useFake('cat > /dev/null\necho done');
    const git = createGitRunner({ timeoutMs: 60_000, env });
    const warnings: string[] = [];
    const onWarning = (warning: Error): void => {
      warnings.push(warning.name);
    };
    process.on('warning', onWarning);
    try {
      async function* input() {
        for (let i = 0; i < 150_000; i++) yield `${'x'.repeat(60)}-${i}\n`;
      }
      expect(await git.runToString(['x'], { ...opts, stdin: input() })).toBe('done\n');
      // Warnings are emitted on the next tick.
      await sleep(20);
    } finally {
      process.off('warning', onWarning);
    }
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });

  it('maps a non-zero exit to GIT_FAILED with scrubbed stderr', async () => {
    const credentials = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    const { env } = await useFake(
      `echo "fatal: bad ${TOKEN} and https://u:p@github.com/o/r and AUTHORIZATION: basic ${credentials}" >&2; exit 128`,
    );
    const git = createGitRunner({ timeoutMs: 5_000, token: TOKEN, env });
    const error = await failure(
      git.runToString(['clone', `https://${TOKEN}@github.com/o/r`], opts),
    );
    expect(error.code).toBe('GIT_FAILED');
    expect(error.details).toMatchObject({ exitCode: 128 });
    const serialized = JSON.stringify({ message: error.message, details: error.details });
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain(credentials);
    expect(serialized).not.toContain('u:p@');
    expect(String(error.details?.stderr)).toContain('fatal: bad ***');
  });

  it('keeps only the last 64 KB of stderr, starting at a line boundary', async () => {
    const { env } = await useFake(
      'yes aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | head -c 300000 >&2; echo END >&2; exit 1',
    );
    const git = createGitRunner({ timeoutMs: 5_000, env });
    const error = await failure(git.runToString(['x'], opts));
    const stderr = String(error.details?.stderr);
    expect(stderr.length).toBeLessThanOrEqual(64 * 1024);
    expect(stderr.trimEnd().endsWith('END')).toBe(true);
    expect(stderr.startsWith('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n')).toBe(true);
  });

  it('never leaks a token that the 64 KB truncation cuts in half', async () => {
    // The kept window starts 5 characters into the token.
    const text = `${'x'.repeat(100)}\n${TOKEN}${'y'.repeat(64 * 1024 - TOKEN.length + 5 - 1)}\n`;
    const keptFrom = Buffer.byteLength(text) - 64 * 1024;
    expect(text.indexOf(TOKEN) + 5).toBe(keptFrom);
    await writeFile(join(work, 'stderr.txt'), text);
    const { env } = await useFake(`cat '${work}/stderr.txt' >&2; exit 1`);
    const git = createGitRunner({ timeoutMs: 5_000, token: TOKEN, env });
    const error = await failure(git.runToString(['x'], opts));
    const stderr = String(error.details?.stderr);
    expect(stderr).not.toContain(TOKEN.slice(5));
    expect(stderr).not.toContain(TOKEN.slice(5, 15));
  });

  it('raises GIT_FAILED when git cannot be started', async () => {
    const git = createGitRunner({ timeoutMs: 5_000, env: { PATH: work } });
    const error = await failure(git.runToString(['--version'], opts));
    expect(error.code).toBe('GIT_FAILED');
    expect(error.message).toContain('could not start git');
  });

  describe('timeouts', () => {
    it('kills a hung git on the wall-clock timeout and raises GIT_TIMEOUT', async () => {
      const { env } = await useFake(`echo $$ > '${work}/pid'\nexec sleep 30`);
      const git = createGitRunner({ timeoutMs: 1_000, env });
      const started = Date.now();
      const error = await failure(git.runToString(['log'], opts));
      expect(error.code).toBe('GIT_TIMEOUT');
      expect(error.retryable).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(isAlive(await readPid())).toBe(false);
    });

    it('escalates to SIGKILL when git ignores SIGTERM', async () => {
      const { env } = await useFake(
        `trap '' TERM\necho $$ > '${work}/pid'\nwhile true; do sleep 0.05; done`,
      );
      const git = createGitRunner({ timeoutMs: 1_000, killGraceMs: 300, env });
      const error = await failure(git.runToString(['log'], opts));
      expect(error.code).toBe('GIT_TIMEOUT');
      expect(isAlive(await readPid())).toBe(false);
    });

    it('applies a per-call wall-clock override', async () => {
      const { env } = await useFake('exec sleep 30');
      const git = createGitRunner({ timeoutMs: 60_000, env });
      const error = await failure(git.runToString(['log'], { ...opts, timeoutMs: 100 }));
      expect(error.code).toBe('GIT_TIMEOUT');
      expect(error.details).toMatchObject({ timeoutMs: 100 });
    });

    it('raises GIT_TIMEOUT when git goes silent for longer than the idle timeout', async () => {
      const { env } = await useFake(`echo $$ > '${work}/pid'\necho first\nexec sleep 30`);
      const git = createGitRunner({ timeoutMs: 60_000, env });
      const error = await failure(git.runToString(['log'], { ...opts, idleTimeoutMs: 700 }));
      expect(error.code).toBe('GIT_TIMEOUT');
      expect(error.message).toContain('silent');
      expect(error.details).toMatchObject({ idleTimeoutMs: 700 });
      expect(isAlive(await readPid())).toBe(false);
    });

    it('re-arms the idle timeout on every chunk and has no wall-clock limit', async () => {
      const { env } = await useFake('for i in 1 2 3 4 5 6; do echo $i; sleep 0.25; done');
      // Total runtime (~1.5 s) exceeds both the idle limit and the runner's default wall limit.
      const git = createGitRunner({ timeoutMs: 500, env });
      const out = await git.runToString(['log'], { ...opts, idleTimeoutMs: 900 });
      expect(out).toBe('1\n2\n3\n4\n5\n6\n');
    });

    it('does not count consumer time as idle: a slow consumer never triggers it', async () => {
      const { env } = await useFake('echo one; sleep 1.5; echo two');
      const git = createGitRunner({ timeoutMs: 60_000, env });
      const seen: string[] = [];
      for await (const chunk of git.run(['log'], { ...opts, idleTimeoutMs: 1_000 })) {
        seen.push(chunk.toString());
        // Longer than the idle limit, while git is still running.
        if (seen.length === 1) await sleep(1_300);
      }
      expect(seen.join('')).toBe('one\ntwo\n');
    });

    it('ignores a timer that fires after git has already exited', async () => {
      const { env } = await useFake('echo one');
      const git = createGitRunner({ timeoutMs: 60_000, env });
      const seen: string[] = [];
      for await (const chunk of git.run(['log'], { ...opts, timeoutMs: 1_500 })) {
        seen.push(chunk.toString());
        // The wall-clock timer fires while we sit on the first chunk; git exited long ago.
        if (seen.length === 1) await sleep(2_500);
      }
      expect(seen.join('')).toBe('one\n');
    });
  });

  it('aborts on signal, kills the process, and raises ABORTED', async () => {
    const { env } = await useFake(`echo $$ > '${work}/pid'\nexec sleep 30`);
    const git = createGitRunner({ timeoutMs: 60_000, env });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1_000);
    const error = await failure(git.runToString(['log'], { signal: controller.signal }));
    expect(error.code).toBe('ABORTED');
    expect(isAlive(await readPid())).toBe(false);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const { env } = await useFake('echo ok');
    const git = createGitRunner({ timeoutMs: 5_000, env });
    const error = await failure(git.runToString(['log'], { signal: AbortSignal.abort() }));
    expect(error.code).toBe('ABORTED');
  });

  it('kills the process when the consumer stops reading early', async () => {
    const { env } = await useFake(`echo $$ > '${work}/pid'\necho first\nexec sleep 30`);
    const git = createGitRunner({ timeoutMs: 60_000, env });
    for await (const chunk of git.run(['log'], opts)) {
      expect(chunk.toString()).toContain('first');
      break;
    }
    expect(isAlive(await readPid())).toBe(false);
  });

  it('fails and kills git when the stdin source throws', async () => {
    const { env } = await useFake('exec cat');
    const git = createGitRunner({ timeoutMs: 5_000, env });
    async function* broken(): AsyncGenerator<string> {
      yield 'a\n';
      throw new Error('boom');
    }
    const error = await failure(git.runToString(['x'], { ...opts, stdin: broken() }));
    expect(error.code).toBe('GIT_FAILED');
    expect(error.message).toContain('stdin');
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
