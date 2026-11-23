import { describe, expect, test } from 'vitest';
import type { RawCommit } from '../types';
import { aliasesFromCommits } from './aliases';

const sha = (n: number) => n.toString(16).padStart(40, '0');

function commit(n: number, o: Partial<RawCommit> = {}): RawCommit {
  return {
    sha: sha(n),
    parents: [],
    authorName: 'Ada',
    authorEmail: 'ada@example.com',
    authoredAt: new Date(Date.UTC(2026, 0, n)),
    committerName: 'Committer',
    committerEmail: 'committer@example.com',
    committedAt: new Date(Date.UTC(2026, 0, n)),
    subject: 's',
    coAuthorTrailers: [],
    files: [],
    ...o,
  };
}

describe('aliasesFromCommits', () => {
  test('counts authors, ignores committers, tracks dates and the latest sample', async () => {
    const aliases = await aliasesFromCommits([
      commit(2),
      commit(1, { authorName: 'A. L.' }),
      commit(3),
    ]);
    expect(aliases).toEqual([
      {
        email: 'ada@example.com',
        name: 'Ada',
        names: [
          { name: 'A. L.', count: 1 },
          { name: 'Ada', count: 2 },
        ],
        sampleSha: sha(3),
        authoredSampleSha: sha(3),
        commitCount: 3,
        firstSeenAt: new Date('2026-01-01T00:00:00Z'),
        lastSeenAt: new Date('2026-01-03T00:00:00Z'),
      },
    ]);
  });

  test('co-authors count once per commit; a co-author equal to the author is not double counted', async () => {
    const aliases = await aliasesFromCommits([
      commit(1, {
        coAuthorTrailers: [
          'Bob <BOB@example.com>',
          'Bob Again <bob@example.com>',
          'Ada <Ada@Example.com>',
          'malformed trailer',
        ],
      }),
    ]);
    expect(aliases.map((a) => [a.email, a.commitCount])).toEqual([
      ['ada@example.com', 1],
      ['bob@example.com', 1],
    ]);
  });

  test('co-author-only emails have no authored sample; the sample is still the newest commit', async () => {
    const aliases = await aliasesFromCommits([
      commit(1, { authorEmail: 'bob@example.com', authorName: 'Bob' }),
      commit(5, { coAuthorTrailers: ['Bob <bob@example.com>', 'Cat <cat@example.com>'] }),
    ]);
    const bob = aliases.find((a) => a.email === 'bob@example.com');
    expect(bob).toMatchObject({ sampleSha: sha(5), authoredSampleSha: sha(1), commitCount: 2 });
    expect(bob?.lastSeenAt).toEqual(new Date('2026-01-05T00:00:00Z'));
    const cat = aliases.find((a) => a.email === 'cat@example.com');
    expect(cat).toMatchObject({ sampleSha: sha(5), authoredSampleSha: null, name: 'Cat' });
  });

  test('email-shaped names, including in co-author trailers, are sanitized', async () => {
    const aliases = await aliasesFromCommits([
      commit(1, {
        authorName: 'ada@example.com',
        coAuthorTrailers: [
          'bob@example.com <bob@example.com>',
          'Cat <cat@example.com>',
          '<dan@example.com> <dan@example.com>',
        ],
      }),
      commit(2, { authorName: 'ada <ada@example.com>' }),
    ]);
    expect(aliases.map((a) => [a.email, a.name, a.names])).toEqual([
      ['ada@example.com', 'ada', [{ name: 'ada', count: 2 }]],
      ['bob@example.com', 'bob', [{ name: 'bob', count: 1 }]],
      ['cat@example.com', 'Cat', [{ name: 'Cat', count: 1 }]],
      ['dan@example.com', '', []],
    ]);
    for (const alias of aliases) {
      expect(JSON.stringify([alias.name, alias.names])).not.toContain('@');
    }
  });

  test('accepts async iterables and is independent of order', async () => {
    const commits = [
      commit(1),
      commit(2, { authorName: 'Other' }),
      commit(3, { authorName: 'Other' }),
    ];
    async function* stream() {
      for (const c of [...commits].reverse()) yield c;
    }
    expect(await aliasesFromCommits(stream())).toEqual(await aliasesFromCommits(commits));
    expect((await aliasesFromCommits(commits))[0]?.name).toBe('Other');
  });

  test('no commits, no aliases', async () => {
    expect(await aliasesFromCommits([])).toEqual([]);
  });
});
