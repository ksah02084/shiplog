import { describe, expect, test } from 'vitest';
import { EXIT, parseArgs, runCli, USAGE } from './cli';

describe('parseArgs', () => {
  test('splits a command, its arguments and its flags', () => {
    expect(parseArgs(['repo:delete', 'acme/widgets', '--force'])).toEqual({
      command: 'repo:delete',
      positional: ['acme/widgets'],
      flags: new Set(['--force']),
    });
  });

  test('ignores the separator a package manager passes through', () => {
    expect(parseArgs(['--', 'run:status', 'abc', '--json'])).toMatchObject({
      command: 'run:status',
      positional: ['abc'],
    });
  });

  test('everything after a second separator is an argument, even when it starts with a dash', () => {
    expect(parseArgs(['run:full', '--', '-odd/name'])).toMatchObject({
      positional: ['-odd/name'],
      flags: new Set(),
    });
  });

  test('no arguments at all', () => {
    expect(parseArgs([])).toEqual({ command: null, positional: [], flags: new Set() });
  });
});

describe('usage errors need neither configuration nor a database', () => {
  async function run(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    let loaded = false;
    const code = await runCli(
      argv,
      { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
      async () => {
        loaded = true;
        throw new Error('the context must not be needed');
      },
    );
    return { code, out: out.join(''), err: err.join(''), loaded };
  }

  test.each([
    [[], 'no command given'],
    [['nope'], 'unknown command "nope"'],
    [['repo:delete'], 'repo:delete needs <owner/name>'],
    [['repo:delete', 'not a repo'], 'is not a repository'],
    [['repo:delete', 'a/b', 'c/d'], 'takes one argument'],
    [['run:full', 'a/b', '--force'], 'run:full does not take --force'],
    [['run:status', 'not-a-uuid'], 'is not a run id'],
    [['run:status', '00000000-0000-0000-0000-000000000000', '--force'], 'does not take --force'],
  ])('%j exits 2 and says why', async (argv, message) => {
    const result = await run(argv);
    expect(result.code).toBe(EXIT.usage);
    expect(result.err).toContain(message);
    expect(result.err).toContain('Usage: cli <command>');
    expect(result.out).toBe('');
    expect(result.loaded).toBe(false);
  });

  test('--help prints the usage and succeeds', async () => {
    const result = await run(['--help']);
    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toBe(USAGE);
    expect((await run(['run:status', '-h'])).code).toBe(EXIT.ok);
    expect((await run(['help'])).loaded).toBe(false);
  });

  test('a valid command loads the context; a failure there is exit 1 with the reason', async () => {
    const err: string[] = [];
    const code = await runCli(
      ['run:status', '018f0000-0000-7000-8000-000000000000'],
      { stdout: () => undefined, stderr: (t) => err.push(t) },
      async () => {
        throw new Error('DATABASE_URL: is required');
      },
    );
    expect(code).toBe(EXIT.failure);
    expect(err.join('')).toContain('DATABASE_URL: is required');
  });
});
