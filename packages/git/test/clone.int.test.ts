import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloneBare, fetchDefaultBranch, headSha, writeCommitGraph } from '../src';
import {
  createFixtureRepo,
  type FixtureRepo,
  type GitHttpServer,
  startGitHttpServer,
} from '../src/testing';
import { newRunner, opts, readCommits } from './helpers/git';

const TOKEN = 'ghp_integrationTestToken0123456789';

let root: string;
let server: GitHttpServer | undefined;
let source: FixtureRepo | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'shiplog-clone-'));
});

afterEach(async () => {
  await server?.close();
  await source?.dispose();
  server = undefined;
  source = undefined;
  await rm(root, { recursive: true, force: true });
});

/** Publishes a fixture as a bare repo named `repo.git` under `<root>/served`. */
async function serve(repo: FixtureRepo, token?: string): Promise<GitHttpServer> {
  const served = join(root, 'served');
  await repo.git(['clone', '--bare', '--quiet', repo.dir, join(served, 'repo.git')]);
  server = await startGitHttpServer(served, token);
  return server;
}

/** A runner that may talk plain http (the test server) and scopes the token to it. */
function runnerFor(http: GitHttpServer, token?: string) {
  return createRunner({ token, authScope: http.baseUrl });
}

function createRunner(overrides: { token?: string; authScope?: string; timeoutMs?: number }) {
  return newRunner({ ...overrides, protocols: ['http'] });
}

const oneCommit = [{ op: 'commit', id: 'c1', message: 'one', files: { 'a.txt': 'a\n' } }] as const;

describe('writeCommitGraph', () => {
  it('writes a commit-graph with changed-path filters for the clone', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source);
    const dir = join(root, 'graph.git');
    const git = runnerFor(http);
    await cloneBare(git, { url: `${http.baseUrl}repo.git`, dir }, opts);
    await writeCommitGraph(git, dir, opts);
    const info = await readdir(join(dir, 'objects', 'info'));
    expect(info).toContain('commit-graph');
    const verified = await git.runToString(['commit-graph', 'verify'], { ...opts, cwd: dir });
    expect(verified).toBe('');
  });
});

describe('cloneBare', () => {
  it('clones over http with the token sent as a header and never stored or put in argv', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source, TOKEN);
    const dir = join(root, 'clone.git');

    await cloneBare(runnerFor(http, TOKEN), { url: `${http.baseUrl}repo.git`, dir }, opts);

    const expected = `basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`;
    expect(http.authorizations).toContain(expected);
    expect(await headSha(newRunner(), dir, opts)).toBe(source.sha('c1'));

    const config = await readFile(join(dir, 'config'), 'utf8');
    expect(config).not.toContain(TOKEN);
    expect(config).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString('base64'));
    expect(config).toContain('bare = true');
    expect(await readdir(join(dir, 'refs'))).toContain('heads');
    expect(await readdir(join(dir, 'refs', 'tags'))).toEqual([]);
    // The temp sibling was renamed into place, not left behind.
    expect((await readdir(root)).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('refuses http unless the runner allows that protocol (https is the default)', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source);
    const error = await cloneBare(
      newRunner({ timeoutMs: 20_000 }),
      { url: `${http.baseUrl}repo.git`, dir: join(root, 'c.git') },
      opts,
    ).catch((e) => e);
    expect(error).toMatchObject({ code: 'GIT_FAILED' });
    expect(String(error.details?.stderr)).toMatch(/not allowed/i);
    expect(http.authorizations).toEqual([]);
  });

  it('fails with REPO_NOT_FOUND without the token and leaks nothing in the error', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source, TOKEN);
    const url = `${http.baseUrl}repo.git`;
    const error = await cloneBare(runnerFor(http), { url, dir: join(root, 'c.git') }, opts).catch(
      (e) => e,
    );
    expect(error).toMatchObject({ code: 'REPO_NOT_FOUND' });

    // With a wrong token the secret must still not show up anywhere in the thrown error.
    const wrong = await cloneBare(
      runnerFor(http, 'wrong-token-value'),
      { url, dir: join(root, 'c2.git') },
      opts,
    ).catch((e) => e);
    const serialized = JSON.stringify({
      m: wrong.message,
      d: wrong.details,
      c: String(wrong.cause?.message),
    });
    expect(serialized).not.toContain('wrong-token-value');
  });

  it('leaves nothing behind after a failed clone, and a retry succeeds', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source, TOKEN);
    const url = `${http.baseUrl}repo.git`;
    const dir = join(root, 'clone.git');

    await expect(cloneBare(runnerFor(http), { url, dir }, opts)).rejects.toMatchObject({
      code: 'REPO_NOT_FOUND',
    });
    expect(await readdir(root)).toEqual(['served']);

    await cloneBare(runnerFor(http, TOKEN), { url, dir }, opts);
    expect(await headSha(newRunner(), dir, opts)).toBe(source.sha('c1'));
    expect((await readdir(root)).sort()).toEqual(['clone.git', 'served']);
  });

  it('reports a missing repository as REPO_NOT_FOUND', async () => {
    source = await createFixtureRepo([...oneCommit]);
    const http = await serve(source);
    const error = await cloneBare(
      runnerFor(http),
      { url: `${http.baseUrl}nope.git`, dir: join(root, 'c.git') },
      opts,
    ).catch((e) => e);
    expect(error).toMatchObject({ code: 'REPO_NOT_FOUND' });
  });

  it('reports a repository without commits as REPO_EMPTY and leaves nothing behind', async () => {
    source = await createFixtureRepo();
    const http = await serve(source);
    const error = await cloneBare(
      runnerFor(http),
      { url: `${http.baseUrl}repo.git`, dir: join(root, 'c.git') },
      opts,
    ).catch((e) => e);
    expect(error).toMatchObject({ code: 'REPO_EMPTY' });
    expect(await readdir(root)).toEqual(['served']);
  });

  it('raises CLONE_TIMEOUT when the server never answers, leaving nothing behind', async () => {
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    try {
      const error = await cloneBare(
        createRunner({ timeoutMs: 500 }),
        { url: `http://127.0.0.1:${port}/repo.git`, dir: join(root, 'c.git') },
        opts,
      ).catch((e) => e);
      expect(error).toMatchObject({ code: 'CLONE_TIMEOUT', retryable: true });
      expect(await readdir(root)).toEqual([]);
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it('honours a per-call timeout override', async () => {
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    try {
      const error = await cloneBare(
        createRunner({ timeoutMs: 60_000 }),
        { url: `http://127.0.0.1:${port}/repo.git`, dir: join(root, 'c.git') },
        { ...opts, timeoutMs: 400 },
      ).catch((e) => e);
      expect(error).toMatchObject({ code: 'CLONE_TIMEOUT' });
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });
});

describe('fetchDefaultBranch', () => {
  it('fast-forwards new commits and follows a force-push', async () => {
    source = await createFixtureRepo([
      { op: 'commit', id: 'c1', message: 'one', files: { 'a.txt': 'a\n' } },
      { op: 'commit', id: 'c2', message: 'two', files: { 'b.txt': 'b\n' } },
    ]);
    const http = await serve(source);
    const git = runnerFor(http);
    const dir = join(root, 'clone.git');
    await cloneBare(git, { url: `${http.baseUrl}repo.git`, dir }, opts);
    expect((await readCommits(git, dir)).map((c) => c.sha)).toEqual([
      source.sha('c2'),
      source.sha('c1'),
    ]);

    // New commit upstream.
    await source.apply([{ op: 'commit', id: 'c3', message: 'three', files: { 'c.txt': 'c\n' } }]);
    await source.git(['push', '--quiet', join(root, 'served', 'repo.git'), 'main']);
    await fetchDefaultBranch(git, dir, 'main', opts);
    expect(await headSha(git, dir, opts)).toBe(source.sha('c3'));

    // History rewritten upstream: the local branch is force-updated to the new tip.
    await source.apply([
      { op: 'forcePush', to: 'c1' },
      { op: 'commit', id: 'c4', message: 'replacement', files: { 'd.txt': 'd\n' } },
    ]);
    await source.git(['push', '--quiet', '--force', join(root, 'served', 'repo.git'), 'main']);
    await fetchDefaultBranch(git, dir, 'main', opts);
    expect((await readCommits(git, dir)).map((c) => c.sha)).toEqual([
      source.sha('c4'),
      source.sha('c1'),
    ]);
  });
});
