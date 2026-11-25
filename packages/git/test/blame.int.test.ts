import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type BlameResult, blameFile } from '../src';
import { parseIncremental } from '../src/blame';
import { createFixtureRepo, type FixtureRepo, type FixtureStep } from '../src/testing';
import { buildScenario } from './fixtures/scenarios';
import { newRunner, opts } from './helpers/git';

const git = newRunner();
const repos: FixtureRepo[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.dispose()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(steps: FixtureStep[]): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(steps);
  repos.push(repo);
  return repo;
}

/** Blame of `path` at HEAD as `{ label: lines }`, with commit shas translated back to labels. */
async function blame(
  repo: FixtureRepo,
  path: string,
  ignoreRevs: string[] = [],
): Promise<Record<string, number>> {
  const result = await blameRaw(repo, path, ignoreRevs);
  const labelOf = new Map(Object.entries(repo.shas).map(([label, sha]) => [sha, label]));
  return Object.fromEntries(result.segments.map((s) => [labelOf.get(s.commitSha), s.lines]));
}

async function blameRaw(
  repo: FixtureRepo,
  path: string,
  ignoreRevs: string[] = [],
): Promise<BlameResult> {
  let ignoreRevsFile: string | undefined;
  if (ignoreRevs.length > 0) {
    const dir = await mkdtemp(join(tmpdir(), 'shiplog-ignore-'));
    dirs.push(dir);
    ignoreRevsFile = join(dir, 'ignore-revs');
    await writeFile(ignoreRevsFile, `${ignoreRevs.map((id) => repo.sha(id)).join('\n')}\n`);
  }
  const headSha = (await repo.git(['rev-parse', 'HEAD'])).trim();
  return blameFile(git, repo.dir, { ...opts, headSha, path, ignoreRevsFile });
}

/** Blame without `-w -M -C`, for contrast. */
async function plainBlame(repo: FixtureRepo, path: string): Promise<Record<string, number>> {
  const out = await repo.git(['blame', '--incremental', 'HEAD', '--', path]);
  const result = await parseIncremental(
    (async function* () {
      yield Buffer.from(out);
    })(),
  );
  const labelOf = new Map(Object.entries(repo.shas).map(([label, sha]) => [sha, label]));
  return Object.fromEntries(result.segments.map((s) => [labelOf.get(s.commitSha), s.lines]));
}

const ADA = { name: 'Ada', email: 'ada@example.com' };
const BOB = { name: 'Bob', email: 'bob@example.com' };
// Moves are only detected for blocks of at least 20 alphanumeric characters.
const block = (prefix: string, n: number): string =>
  Array.from({ length: n }, (_, i) => `${prefix} statement number ${i + 1} of the block\n`).join(
    '',
  );

describe('blameFile', () => {
  it('attributes edited and added lines to the commit that wrote them', async () => {
    const repo = await buildScenario('linear');
    const result = await blameRaw(repo, 'src/a.ts');
    // c1: a 1, a 3 survive; c2 (bob) rewrote line 2 and appended two lines.
    expect(result.totalLines).toBe(5);
    expect(await blame(repo, 'src/a.ts')).toEqual({ c1: 2, c2: 3 });
  });

  it('follows a rename with an edit and a pure rename', async () => {
    const repo = await buildScenario('renames');
    expect(await blame(repo, 'src/lib/final.ts')).toEqual({ c1: 9, c2: 1 });
  });

  it('keeps the author of lines moved within a file (-M)', async () => {
    const repo = await fixture([
      {
        op: 'commit',
        id: 'c1',
        message: 'write',
        author: ADA,
        files: { 'f.ts': block('a', 6) + block('b', 6) },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'reorder',
        author: BOB,
        files: { 'f.ts': block('b', 6) + block('a', 6) },
      },
    ]);
    expect(await blame(repo, 'f.ts')).toEqual({ c1: 12 });
  });

  it('keeps the author of lines moved between files changed in one commit (-C)', async () => {
    const repo = await fixture([
      {
        op: 'commit',
        id: 'c1',
        message: 'write',
        author: ADA,
        files: { 'x.ts': block('moved', 8), 'y.ts': 'start\n' },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'move the block over',
        author: BOB,
        files: { 'x.ts': 'left\n', 'y.ts': `start\n${block('moved', 8)}` },
      },
    ]);
    expect(await blame(repo, 'y.ts')).toEqual({ c1: 9 });
    // Plain blame credits the mover, so the assertion above depends on the flags.
    expect(await plainBlame(repo, 'y.ts')).toEqual({ c1: 1, c2: 8 });
  });

  it('ignores whitespace-only changes (-w)', async () => {
    const repo = await fixture([
      {
        op: 'commit',
        id: 'c1',
        message: 'write',
        author: ADA,
        files: { 'f.ts': 'if (a) {\nrun();\n}\n' },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'indent',
        author: BOB,
        files: { 'f.ts': 'if (a) {\n    run();\n}\n' },
      },
    ]);
    expect(await blame(repo, 'f.ts')).toEqual({ c1: 3 });
  });

  it('skips the commits of the ignore-revs file', async () => {
    const repo = await fixture([
      {
        op: 'commit',
        id: 'c1',
        message: 'write',
        author: ADA,
        files: { 'f.ts': "const a = 'x'\nconst b = 'y'\n" },
      },
      {
        op: 'commit',
        id: 'sweep',
        message: 'quotes',
        author: BOB,
        files: { 'f.ts': 'const a = "x";\nconst b = "y";\n' },
      },
      {
        op: 'commit',
        id: 'c3',
        message: 'more',
        author: BOB,
        files: { 'f.ts': 'const a = "x";\nconst b = "y";\nconst c = 1;\n' },
      },
    ]);
    expect(await blame(repo, 'f.ts')).toEqual({ sweep: 2, c3: 1 });
    expect(await blame(repo, 'f.ts', ['sweep'])).toEqual({ c1: 2, c3: 1 });
  });

  it('may attribute lines to an ignored commit when they have no earlier author', async () => {
    const repo = await fixture([
      { op: 'commit', id: 'c1', message: 'write', author: ADA, files: { 'f.ts': 'one\n' } },
      {
        op: 'commit',
        id: 'sweep',
        message: 'add',
        author: BOB,
        files: { 'f.ts': 'one\nbrand new\n' },
      },
    ]);
    // Nothing to hand the new line to, so it stays with the ignored commit (the caller treats it
    // as unattributed).
    expect(await blame(repo, 'f.ts', ['sweep'])).toEqual({ c1: 1, sweep: 1 });
  });

  it('counts the lines of a binary file split at newlines, and nothing for an empty one', async () => {
    const repo = await buildScenario('binary');
    // Only the text file is kept by the last commit; the logo was deleted.
    expect(await blame(repo, 'src/a.ts')).toEqual({ c1: 2, c2: 1 });
    const bin = await fixture([
      {
        op: 'commit',
        id: 'c1',
        message: 'bin',
        author: ADA,
        files: { 'b.bin': Buffer.from([1, 0, 2, 10, 3, 0, 10, 4]), 'empty.txt': '' },
      },
    ]);
    expect(await blame(bin, 'b.bin')).toEqual({ c1: 3 });
    expect((await blameRaw(bin, 'empty.txt')).totalLines).toBe(0);
  });

  it('blames paths with spaces, unicode, newlines and a leading dash', async () => {
    const repo = await buildScenario('weird-paths');
    expect(await blame(repo, 'with space.txt')).toEqual({ c1: 1 });
    expect(await blame(repo, 'ünï/cødé ファイル.md')).toEqual({ c1: 2 });
    expect(await blame(repo, '-leading-dash.txt')).toEqual({ c1: 4 });
    expect(await blame(repo, '-dash\nand newline.txt')).toEqual({ c1: 3 });
  });

  it('fails with GIT_FAILED for a path that is not in the tree', async () => {
    const repo = await buildScenario('linear');
    await expect(blameRaw(repo, 'nope.ts')).rejects.toMatchObject({ code: 'GIT_FAILED' });
  });

  it('rejects a head that is not a full sha', async () => {
    const repo = await buildScenario('linear');
    await expect(
      blameFile(git, repo.dir, { ...opts, headSha: 'HEAD', path: 'src/a.ts' }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('stops when aborted', async () => {
    const repo = await buildScenario('linear');
    const controller = new AbortController();
    controller.abort();
    const headSha = (await repo.git(['rev-parse', 'HEAD'])).trim();
    await expect(
      blameFile(git, repo.dir, { signal: controller.signal, headSha, path: 'src/a.ts' }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
