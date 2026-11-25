import { aliasesFromCommits } from '@shiplog/core';
import { describe, expect, it } from 'vitest';
import { logCommits, logIdentities } from '../src';
import { createFixtureRepo } from '../src/testing';
import { buildScenario, SCENARIO_NAMES } from './fixtures/scenarios';
import { collect, newRunner, opts } from './helpers/git';

const git = newRunner();

describe('logIdentities', () => {
  it.each(SCENARIO_NAMES)('derives the same aliases as logCommits in scenario %s', async (name) => {
    const repo = await buildScenario(name);
    try {
      const full = await aliasesFromCommits(
        await collect(logCommits(git, repo.dir, { range: 'HEAD' }, opts)),
      );
      const light = await aliasesFromCommits(logIdentities(git, repo.dir, 'HEAD', opts));
      expect(light).toEqual(full);
      expect(light.length).toBeGreaterThan(0);
    } finally {
      await repo.dispose();
    }
  });

  it('yields sha, author, date and unfolded co-author trailers, in log order', async () => {
    const repo = await createFixtureRepo([
      { op: 'commit', id: 'a', message: 'one', files: { 'a.txt': 'a\n' } },
      {
        op: 'commit',
        id: 'b',
        message: 'two',
        author: { name: 'Bee', email: 'bee@example.com' },
        trailers: ['Co-authored-by: Cy <cy@example.com>', 'Co-authored-by: Di <di@example.com>'],
        files: { 'b.txt': 'b\n' },
      },
    ]);
    try {
      const commits = await collect(logIdentities(git, repo.dir, 'HEAD', opts));
      expect(commits.map((c) => c.sha)).toEqual([repo.sha('b'), repo.sha('a')]);
      expect(commits[0]).toMatchObject({
        authorName: 'Bee',
        authorEmail: 'bee@example.com',
        coAuthorTrailers: ['Cy <cy@example.com>', 'Di <di@example.com>'],
      });
      expect(commits[0]?.authoredAt).toBeInstanceOf(Date);
      expect(commits[1]?.coAuthorTrailers).toEqual([]);
    } finally {
      await repo.dispose();
    }
  });

  it('reads a range and rejects an option-like revision', async () => {
    const repo = await createFixtureRepo([
      { op: 'commit', id: 'a', message: 'one', files: { 'a.txt': 'a\n' } },
      { op: 'commit', id: 'b', message: 'two', files: { 'b.txt': 'b\n' } },
    ]);
    try {
      const range = await collect(logIdentities(git, repo.dir, `${repo.sha('a')}..HEAD`, opts));
      expect(range.map((c) => c.sha)).toEqual([repo.sha('b')]);
      await expect(collect(logIdentities(git, repo.dir, '--all', opts))).rejects.toMatchObject({
        code: 'GIT_FAILED',
      });
    } finally {
      await repo.dispose();
    }
  });
});
