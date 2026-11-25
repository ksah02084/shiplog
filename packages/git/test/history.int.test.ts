import { afterEach, describe, expect, it } from 'vitest';
import {
  assertGitVersion,
  firstParentShas,
  headSha,
  isAncestor,
  logCommits,
  lsTree,
  mergeBase,
  readBlobs,
  readFileAtHead,
  revertedShas,
  revListNoMerges,
  unreachableFrom,
} from '../src';
import { createFixtureRepo, type FixtureRepo, type FixtureStep } from '../src/testing';
import { buildScenario, type ScenarioName } from './fixtures/scenarios';
import { collect, file, newRunner, opts, readCommits } from './helpers/git';

const git = newRunner();
const repos: FixtureRepo[] = [];

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.dispose()));
});

async function scenario(name: ScenarioName): Promise<FixtureRepo> {
  const repo = await buildScenario(name);
  repos.push(repo);
  return repo;
}

async function fixture(steps: FixtureStep[] = []): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(steps);
  repos.push(repo);
  return repo;
}

async function* items<T>(values: T[]): AsyncGenerator<T> {
  for (const value of values) yield value;
}

/** Commits a tree whose file names are raw bytes (not creatable through most file systems). */
async function commitRawNames(repo: FixtureRepo, names: Buffer[]): Promise<string> {
  const blob = (await repo.git(['hash-object', '-w', '--stdin'], { input: 'x\n' })).trim();
  const entries = names.map((name) =>
    Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), name, Buffer.from([0])]),
  );
  const tree = (await repo.git(['mktree', '-z'], { input: Buffer.concat(entries) })).trim();
  const sha = (await repo.git(['commit-tree', tree, '-m', 'raw names'])).trim();
  await repo.git(['update-ref', 'refs/heads/main', sha]);
  return sha;
}

describe('logCommits selection', () => {
  it('reads only the commits in a range', async () => {
    const r = await scenario('linear');
    const commits = await readCommits(git, r.dir, `${r.sha('c1')}..HEAD`);
    expect(commits.map((c) => c.sha)).toEqual([r.sha('c3'), r.sha('c2')]);
  });

  it('reads exactly the requested shas (including commits no longer reachable)', async () => {
    const r = await scenario('force-push');
    const wanted = [r.sha('old'), r.sha('base')];
    const commits = await collect(logCommits(git, r.dir, { shas: items(wanted) }, opts));
    expect(commits.map((c) => c.sha).sort()).toEqual([...wanted].sort());
    expect(commits.find((c) => c.sha === r.sha('old'))?.files).toHaveLength(1);
  });

  it('rejects something that is not a sha instead of passing it to git', async () => {
    const r = await scenario('linear');
    await expect(
      collect(logCommits(git, r.dir, { shas: items(['--all']) }, opts)),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('does not read a range that looks like an option', async () => {
    const r = await scenario('linear');
    await expect(readCommits(git, r.dir, '--output=/tmp/should-not-exist')).rejects.toMatchObject({
      code: 'GIT_FAILED',
    });
  });

  it('reports an unknown revision as GIT_FAILED', async () => {
    const r = await scenario('linear');
    await expect(readCommits(git, r.dir, `${'0'.repeat(40)}..HEAD`)).rejects.toMatchObject({
      code: 'GIT_FAILED',
    });
  });

  it('keeps author and committer offsets as instants', async () => {
    const r = await fixture([
      {
        op: 'commit',
        id: 'tz',
        message: 'tz',
        files: { 'a.txt': 'a\n' },
        at: '2024-03-01T10:00:00+05:30',
        committedAt: '2024-03-02T23:30:00-08:00',
      },
    ]);
    const [commit] = await readCommits(git, r.dir);
    expect(commit?.authoredAt.toISOString()).toBe('2024-03-01T04:30:00.000Z');
    expect(commit?.committedAt.toISOString()).toBe('2024-03-03T07:30:00.000Z');
  });

  it('decodes a non-UTF8 author name lossily instead of failing', async () => {
    const r = await fixture();
    const tree = (await r.git(['mktree'], { input: '' })).trim();
    const identity = Buffer.concat([
      Buffer.from('Jos'),
      Buffer.from([0xe9]),
      Buffer.from(' <jose@example.com> 1704099600 +0000'),
    ]);
    const commit = Buffer.concat([
      Buffer.from(`tree ${tree}\nauthor `),
      identity,
      Buffer.from('\ncommitter '),
      identity,
      Buffer.from('\n\nlatin-1 author\n'),
    ]);
    const sha = (
      await r.git(['hash-object', '-t', 'commit', '-w', '--stdin'], { input: commit })
    ).trim();
    await r.git(['update-ref', 'refs/heads/main', sha]);

    const [parsed] = await readCommits(git, r.dir);
    expect(parsed).toMatchObject({
      sha,
      authorName: 'Jos�',
      committerName: 'Jos�',
      subject: 'latin-1 author',
    });
    expect(parsed?.authorEmail).toBe('jose@example.com');
  });

  it('survives 0x1e and 0x1f in author name, subject and trailer', async () => {
    const name = 'Mal\u001fice\u001eX';
    const subject = 'sub\u001fject\u001e!';
    const trailer = 'Ev\u001fil\u001e <evil@example.com>';
    const r = await fixture([
      {
        op: 'commit',
        id: 'evil',
        message: subject,
        author: { name, email: 'm@example.com' },
        trailers: [`Co-authored-by: ${trailer}`],
        files: { 'a.txt': 'a\n' },
      },
      { op: 'commit', id: 'next', message: 'after', files: { 'b.txt': 'b\n' } },
    ]);
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => c.sha)).toEqual([r.sha('next'), r.sha('evil')]);
    expect(commits[1]).toMatchObject({
      authorName: name,
      subject,
      coAuthorTrailers: [trailer],
      files: [file('a.txt', 1, 0)],
    });
  });

  it('unfolds a folded Co-authored-by trailer', async () => {
    const r = await fixture([
      {
        op: 'commit',
        message: 'folded',
        trailers: ['Co-authored-by: Ada\n Lovelace <ada@example.com>'],
        files: { 'a.txt': 'a\n' },
      },
    ]);
    const [commit] = await readCommits(git, r.dir);
    expect(commit?.coAuthorTrailers).toEqual(['Ada Lovelace <ada@example.com>']);
  });

  it('escapes paths that are not valid UTF-8 and keeps one-byte differences distinct', async () => {
    const r = await fixture();
    const sha = await commitRawNames(r, [
      Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74]),
      Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x2e, 0x74, 0x78, 0x74]),
      Buffer.from('plain.txt'),
    ]);
    const [commit] = await readCommits(git, r.dir);
    expect(commit?.files).toEqual([
      { ...file('caf\\350.txt', 1, 0), pathEncoding: 'escaped' },
      { ...file('caf\\351.txt', 1, 0), pathEncoding: 'escaped' },
      file('plain.txt', 1, 0),
    ]);

    const tree = await collect(lsTree(git, r.dir, sha, opts));
    expect(tree.map((e) => [e.path, e.pathEncoding])).toEqual([
      ['caf\\350.txt', 'escaped'],
      ['caf\\351.txt', 'escaped'],
      ['plain.txt', undefined],
    ]);
  });

  it('stops git when the signal aborts mid-stream', async () => {
    const r = await scenario('formatting-sweep');
    const controller = new AbortController();
    const iterator = logCommits(git, r.dir, { range: 'HEAD' }, { signal: controller.signal })[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    controller.abort();
    await expect(
      (async () => {
        for (;;) if ((await iterator.next()).done) return;
      })(),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });
});

describe('assertGitVersion', () => {
  it('accepts the installed git', async () => {
    const version = await assertGitVersion(git, opts);
    expect(version.major).toBeGreaterThanOrEqual(2);
  });
});

describe('refs', () => {
  it('headSha returns the tip, or null for a repository without commits', async () => {
    const r = await scenario('linear');
    expect(await headSha(git, r.dir, opts)).toBe(r.sha('c3'));
    const empty = await fixture();
    expect(await headSha(git, empty.dir, opts)).toBeNull();
  });

  it('isAncestor is false after a force-push and true along a line of history', async () => {
    const r = await scenario('force-push');
    expect(await isAncestor(git, r.dir, r.sha('old'), r.sha('new'), opts)).toBe(false);
    expect(await isAncestor(git, r.dir, r.sha('base'), r.sha('new'), opts)).toBe(true);
    expect(await isAncestor(git, r.dir, r.sha('new'), r.sha('new'), opts)).toBe(true);
  });

  it('isAncestor raises for an unknown object instead of answering false', async () => {
    const r = await scenario('linear');
    await expect(isAncestor(git, r.dir, '0'.repeat(40), r.sha('c1'), opts)).rejects.toMatchObject({
      code: 'GIT_FAILED',
    });
  });

  it('mergeBase finds the fork point and null for unrelated histories', async () => {
    const r = await scenario('merge-commit-pr');
    expect(await mergeBase(git, r.dir, r.sha('f2'), r.sha('m1'), opts)).toBe(r.sha('base'));

    const other = await fixture([
      { op: 'commit', id: 'x', message: 'x', files: { 'x.txt': 'x\n' } },
    ]);
    await r.git(['fetch', '--quiet', other.dir, 'main:refs/heads/unrelated']);
    expect(await mergeBase(git, r.dir, r.sha('m1'), 'unrelated', opts)).toBeNull();
  });

  it('revListNoMerges lists every non-merge commit, firstParentShas the first-parent chain', async () => {
    const r = await scenario('merge-commit-pr');
    const nonMerges = await collect(revListNoMerges(git, r.dir, 'HEAD', opts));
    expect(nonMerges.sort()).toEqual([r.sha('base'), r.sha('f1'), r.sha('f2'), r.sha('m1')].sort());

    // The first-parent chain skips the branch commits but includes the merge commit itself.
    const firstParent = await collect(firstParentShas(git, r.dir, 'HEAD', opts));
    expect(firstParent).toEqual([r.sha('merge'), r.sha('m1'), r.sha('base')]);
  });
});

describe('revertedShas', () => {
  it('maps each reverting commit to the shas it reverts', async () => {
    const r = await scenario('revert');
    expect(await revertedShas(git, r.dir, opts)).toEqual(
      new Map([[r.sha('revert'), [r.sha('bad')]]]),
    );
  });

  it('matches the phrase in any letter case and reports several reverts per commit', async () => {
    const r = await fixture([
      { op: 'commit', id: 'a', message: 'a', files: { 'a.txt': '1\n' } },
      { op: 'commit', id: 'b', message: 'b', files: { 'a.txt': '2\n' } },
      {
        op: 'commit',
        id: 'undo',
        message: 'undo both\n\nthis REVERTS commit {{a}}.\n\nThis Reverts Commit {{b}}.',
        files: { 'a.txt': '0\n' },
      },
    ]);
    expect(await revertedShas(git, r.dir, opts)).toEqual(
      new Map([[r.sha('undo'), [r.sha('a'), r.sha('b')]]]),
    );
  });

  it('is empty without reverts', async () => {
    const r = await scenario('linear');
    expect((await revertedShas(git, r.dir, opts)).size).toBe(0);
  });
});

describe('lsTree', () => {
  it('lists blobs recursively with sizes, paths and shas (weird paths included)', async () => {
    const r = await scenario('weird-paths');
    const entries = await collect(lsTree(git, r.dir, 'HEAD', opts));
    const byPath = new Map(entries.map((e) => [e.path, e]));
    expect(byPath.get('with space.txt')?.size).toBe('line 1\n'.length);
    expect(byPath.get('new\nline.txt')).toBeUndefined();
    expect(byPath.get('-dash\nand newline.txt')?.size).toBe(3 * 'line 1\n'.length - 2 * 0);
    expect(byPath.get('ünï/cødé ファイル.md')).toBeDefined();
    const expectedSha = (await r.git(['rev-parse', 'HEAD:with space.txt'])).trim();
    expect(byPath.get('with space.txt')?.blobSha).toBe(expectedSha);
    expect(entries).toHaveLength(7);
  });

  it('skips submodule entries', async () => {
    const r = await fixture([{ op: 'commit', message: 'a', files: { 'a.txt': 'a\n' } }]);
    const blob = (await r.git(['rev-parse', 'HEAD:a.txt'])).trim();
    const tree = (
      await r.git(['mktree'], {
        input: `100644 blob ${blob}\ta.txt\n160000 commit ${'1'.repeat(40)}\tsub\n`,
      })
    ).trim();
    const entries = await collect(lsTree(git, r.dir, tree, opts));
    expect(entries.map((e) => e.path)).toEqual(['a.txt']);
  });
});

describe('readBlobs and readFileAtHead', () => {
  it('reads blobs by sha in order, with binary content intact and missing ones as null', async () => {
    const r = await scenario('binary');
    const entries = await collect(lsTree(git, r.dir, r.sha('c1'), opts));
    const logo = entries.find((e) => e.path === 'assets/logo.png');
    const names = [
      logo?.blobSha as string,
      '0'.repeat(40),
      entries.find((e) => e.path === 'src/a.ts')?.blobSha as string,
    ];
    const blobs = await collect(readBlobs(git, r.dir, names, opts));
    expect(blobs.map((b) => b.sha)).toEqual(names);
    expect([...(blobs[0]?.content ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
    expect(blobs[1]?.content).toBeNull();
    expect(blobs[2]?.content?.toString()).toBe('line 1\nline 2\n');
  });

  it('reads a multi-MB blob in well under a second', async () => {
    const size = 12 * 1024 * 1024;
    const r = await fixture([
      { op: 'commit', message: 'big', files: { 'big.bin': Buffer.alloc(size, 0x61) } },
    ]);
    const started = performance.now();
    const [blob] = await collect(readBlobs(git, r.dir, ['HEAD:big.bin'], opts));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(blob?.content?.length).toBe(size);
  });

  it('skips blobs over maxBytes and still reads the ones after them', async () => {
    const r = await fixture([
      {
        op: 'commit',
        message: 'files',
        files: { 'big.txt': 'x'.repeat(3 * 1024 * 1024), 'small.txt': 'small\n' },
      },
    ]);
    const blobs = await collect(
      readBlobs(git, r.dir, ['HEAD:big.txt', 'HEAD:small.txt'], { ...opts, maxBytes: 1024 }),
    );
    expect(blobs.map((b) => [b.sha, b.content?.toString() ?? null, b.tooLarge])).toEqual([
      [(await r.git(['rev-parse', 'HEAD:big.txt'])).trim(), null, true],
      [(await r.git(['rev-parse', 'HEAD:small.txt'])).trim(), 'small\n', undefined],
    ]);
  });

  it('reads .mailmap, .gitattributes and .git-blame-ignore-revs at HEAD', async () => {
    const r = await scenario('mailmap-noreply');
    expect(await readFileAtHead(git, r.dir, '.mailmap', opts)).toBe(
      'Ada Lovelace <ada@example.com> <12345+ada@users.noreply.github.com>\n',
    );
    expect(await readFileAtHead(git, r.dir, '.gitattributes', opts)).toBeNull();
    expect(await readFileAtHead(git, r.dir, '.git-blame-ignore-revs', opts)).toBeNull();

    const generated = await scenario('generated-vendored');
    expect(await readFileAtHead(git, generated.dir, '.gitattributes', opts)).toBe(
      'src/api.generated.ts linguist-generated\n',
    );
  });

  it('returns null at HEAD of a repository without commits', async () => {
    const empty = await fixture();
    expect(await readFileAtHead(git, empty.dir, '.mailmap', opts)).toBeNull();
  });

  it('streams many blobs through one process without deadlocking', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`f${i}.txt`, `${'x'.repeat(2000)}${i}\n`]),
    );
    const r = await fixture([{ op: 'commit', message: 'many', files }]);
    const entries = await collect(lsTree(git, r.dir, 'HEAD', opts));
    const blobs = await collect(
      readBlobs(
        git,
        r.dir,
        entries.map((e) => e.blobSha),
        opts,
      ),
    );
    expect(blobs).toHaveLength(300);
    expect(blobs.every((b, i) => b.content?.length === entries[i]?.size)).toBe(true);
  });
});

describe('unreachableFrom', () => {
  it('reports the commits a force-push dropped and none that are still in history', async () => {
    const r = await scenario('force-push');
    const head = (await r.git(['rev-parse', 'HEAD'])).trim();
    const old = r.sha('old');
    const kept = [r.sha('base'), r.sha('new')];
    const result = await unreachableFrom(git, r.dir, head, [old, ...kept], opts);
    expect([...result]).toEqual([old]);
  });

  it('counts a reachable merge commit as reachable', async () => {
    const r = await scenario('merge-commit-pr');
    const head = (await r.git(['rev-parse', 'HEAD'])).trim();
    const result = await unreachableFrom(git, r.dir, head, [r.sha('merge'), r.sha('f1')], opts);
    expect(result.size).toBe(0);
  });

  it('answers for nothing, and treats every sha as unreachable when an object is missing', async () => {
    const r = await scenario('linear');
    const head = (await r.git(['rev-parse', 'HEAD'])).trim();
    expect((await unreachableFrom(git, r.dir, head, [], opts)).size).toBe(0);
    const missing = 'f'.repeat(40);
    const result = await unreachableFrom(git, r.dir, head, [r.sha('c1'), missing], opts);
    expect([...result].sort()).toEqual([r.sha('c1'), missing].sort());
  });
});
