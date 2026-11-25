import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FixtureRepo } from '../src/testing';
import {
  ADA,
  BOB,
  buildScenario,
  CAT,
  SCENARIO_NAMES,
  type ScenarioName,
} from './fixtures/scenarios';
import { brief, commit, file, newRunner, readCommits } from './helpers/git';

const git = newRunner();

/** Builds one scenario for a describe block and tears it down afterwards. */
function withScenario(name: ScenarioName): () => FixtureRepo {
  let repo: FixtureRepo | undefined;
  beforeAll(async () => {
    repo = await buildScenario(name);
  });
  afterAll(async () => {
    await repo?.dispose();
  });
  return () => {
    if (!repo) throw new Error('scenario not built');
    return repo;
  };
}

// Default clock: one hour per commit-creating step, starting 2024-01-01T09:00Z. Newest commit first.
const AUTHORED_AT: Record<ScenarioName, string[]> = {
  linear: ['11:00', '10:00', '09:00'],
  renames: ['11:00', '10:00', '09:00'],
  copies: ['10:00', '09:00'],
  binary: ['11:00', '10:00', '09:00'],
  'merge-commit-pr': ['12:00', '11:00', '10:00', '09:00'],
  // The squash step consumes two clock ticks (merge, then commit).
  'squash-coauthors': ['13:00', '09:00'],
  // Authors' dates survive a rebase; the committer date is the rebase time (13:00).
  'rebase-merge': ['11:00', '10:00', '12:00', '09:00'],
  'formatting-sweep': ['10:00', '09:00'],
  'generated-vendored': ['09:00'],
  'mailmap-noreply': ['11:00', '10:00', '09:00'],
  bots: ['11:00', '10:00', '09:00'],
  'weird-paths': ['10:00', '09:00'],
  'empty-and-root': ['11:00', '10:00', '09:00'],
  // The dropped commit used 10:00, so the replacement is the third step.
  'force-push': ['11:00', '09:00'],
  revert: ['11:00', '10:00', '09:00'],
};

describe('every scenario', () => {
  it.each(SCENARIO_NAMES)('%s has exact authored and committed dates', async (name) => {
    const r = await buildScenario(name);
    try {
      const commits = await readCommits(git, r.dir);
      const iso = (time: string) => `2024-01-01T${time}:00.000Z`;
      expect(commits.map((c) => c.authoredAt.toISOString())).toEqual(AUTHORED_AT[name].map(iso));
      const expectedCommitted =
        name === 'rebase-merge'
          ? ['13:00', '13:00', '12:00', '09:00'].map(iso)
          : AUTHORED_AT[name].map(iso);
      expect(commits.map((c) => c.committedAt.toISOString())).toEqual(expectedCommitted);
    } finally {
      await r.dispose();
    }
  });

  it('is listed', () => {
    expect(SCENARIO_NAMES).toHaveLength(15);
  });
});

describe('linear', () => {
  const repo = withScenario('linear');

  it('parses commits newest first with exact authors, dates, parents and counts', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map(brief)).toEqual([
      {
        sha: r.sha('c3'),
        subject: 'test: cover a',
        author: ADA.name,
        files: [file('test/a.test.ts', 4, 0)],
      },
      {
        sha: r.sha('c2'),
        subject: 'fix: tweak a',
        author: BOB.name,
        files: [file('src/a.ts', 3, 1)],
      },
      {
        sha: r.sha('c1'),
        subject: 'feat: initial import',
        author: ADA.name,
        files: [file('README.md', 2, 0), file('src/a.ts', 3, 0)],
      },
    ]);
    expect(commits.map((c) => c.parents)).toEqual([[r.sha('c2')], [r.sha('c1')], []]);
    expect(commits.map((c) => c.authoredAt.toISOString())).toEqual([
      '2024-01-01T11:00:00.000Z',
      '2024-01-01T10:00:00.000Z',
      '2024-01-01T09:00:00.000Z',
    ]);
    expect(commits[2]).toMatchObject({
      authorEmail: ADA.email,
      committerName: ADA.name,
      committerEmail: ADA.email,
      committedAt: new Date('2024-01-01T09:00:00Z'),
      coAuthorTrailers: [],
    });
  });
});

describe('renames', () => {
  const repo = withScenario('renames');

  it('reports old paths for renames with and without edits', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => c.files)).toEqual([
      [file('src/lib/final.ts', 0, 0, 'src/lib/new-name.ts')],
      [file('src/lib/new-name.ts', 1, 1, 'src/old-name.ts')],
      [file('src/old-name.ts', 10, 0)],
    ]);
  });
});

describe('copies', () => {
  const repo = withScenario('copies');

  it('detects a copy of a file modified in the same commit', async () => {
    const r = repo();
    expect(await readCommits(git, r.dir)).toEqual([
      commit({
        sha: r.sha('c2'),
        parents: [r.sha('c1')],
        author: BOB,
        subject: 'copy base to copy',
        at: '2024-01-01T10:00:00Z',
        files: [file('src/base.ts', 1, 0), file('src/copy.ts', 0, 0, 'src/base.ts')],
      }),
      commit({
        sha: r.sha('c1'),
        parents: [],
        author: ADA,
        subject: 'add base',
        at: '2024-01-01T09:00:00Z',
        files: [file('src/base.ts', 12, 0)],
      }),
    ]);
  });
});

describe('binary', () => {
  const repo = withScenario('binary');

  it('reports null counts for binary files and real counts for text', async () => {
    const commits = await readCommits(git, repo().dir);
    expect(commits.map((c) => c.files)).toEqual([
      [file('assets/logo.png', null, null)],
      [file('assets/logo.png', null, null), file('src/a.ts', 1, 0)],
      [file('assets/logo.png', null, null), file('src/a.ts', 2, 0)],
    ]);
  });
});

describe('merge-commit-pr', () => {
  const repo = withScenario('merge-commit-pr');

  it('includes the branch commits and excludes the merge commit', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => c.sha)).not.toContain(r.sha('merge'));
    expect(commits).toEqual([
      commit({
        sha: r.sha('m1'),
        parents: [r.sha('base')],
        author: ADA,
        subject: 'docs: notes',
        at: '2024-01-01T12:00:00Z',
        files: [file('NOTES.md', 1, 0)],
      }),
      commit({
        sha: r.sha('f2'),
        parents: [r.sha('f1')],
        author: BOB,
        subject: 'feat: part two',
        at: '2024-01-01T11:00:00Z',
        files: [file('src/feature.ts', 2, 0)],
      }),
      commit({
        sha: r.sha('f1'),
        parents: [r.sha('base')],
        author: BOB,
        subject: 'feat: part one',
        at: '2024-01-01T10:00:00Z',
        files: [file('src/feature.ts', 5, 0)],
      }),
      commit({
        sha: r.sha('base'),
        parents: [],
        author: ADA,
        subject: 'initial',
        at: '2024-01-01T09:00:00Z',
        files: [file('src/a.ts', 3, 0)],
      }),
    ]);
  });
});

describe('squash-coauthors', () => {
  const repo = withScenario('squash-coauthors');

  it('parses the squash commit with its co-author trailers and (#N) subject', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => c.sha)).toEqual([r.sha('squash'), r.sha('base')]);
    expect(commits[0]).toMatchObject({
      subject: 'feat: add feature (#12)',
      authorName: ADA.name,
      coAuthorTrailers: [`${BOB.name} <${BOB.email}>`, `${CAT.name} <${CAT.email}>`],
      files: [file('src/feature.ts', 6, 0)],
    });
  });
});

describe('rebase-merge', () => {
  const repo = withScenario('rebase-merge');

  it('parses a linear history with rewritten commits keeping the original authors', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => [c.subject, c.authorName, c.committerName])).toEqual([
      ['feat: two', BOB.name, ADA.name],
      ['feat: one', BOB.name, ADA.name],
      ['chore: unrelated', ADA.name, ADA.name],
      ['initial', ADA.name, ADA.name],
    ]);
    expect(commits[0]?.sha).toBe(r.sha('head'));
    // Rebasing rewrote the commits, so the pre-rebase shas are gone from this history.
    expect(commits.map((c) => c.sha)).not.toContain(r.sha('f1'));
    expect(commits.map((c) => c.parents.length)).toEqual([1, 1, 1, 0]);
    expect(commits[1]?.authoredAt).toEqual(new Date('2024-01-01T10:00:00Z'));
    expect(commits[1]?.committedAt).toEqual(new Date('2024-01-01T13:00:00Z'));
    expect(commits[0]?.files).toEqual([file('src/two.ts', 3, 0)]);
  });
});

describe('formatting-sweep', () => {
  const repo = withScenario('formatting-sweep');

  it('parses a commit touching 25 files with one line each', async () => {
    const r = repo();
    const [sweep] = await readCommits(git, r.dir);
    expect(sweep?.sha).toBe(r.sha('sweep'));
    expect(sweep?.files).toHaveLength(25);
    expect(
      sweep?.files.every((f) => f.additions === 1 && f.deletions === 1 && f.oldPath === null),
    ).toBe(true);
    expect(sweep?.files[0]?.path).toBe('src/f00.ts');
    expect(sweep?.files[24]?.path).toBe('src/f24.ts');
  });
});

describe('generated-vendored', () => {
  const repo = withScenario('generated-vendored');

  it('lists every path with its counts; classification is left to core', async () => {
    const [commit] = await readCommits(git, repo().dir);
    expect(commit?.files).toEqual([
      file('.gitattributes', 1, 0),
      file('dist/bundle.min.js', 1, 0),
      file('package-lock.json', 20, 0),
      file('src/api.generated.ts', 8, 0),
      file('src/index.ts', 3, 0),
      file('vendor/lib/x.js', 5, 0),
    ]);
  });
});

describe('mailmap-noreply', () => {
  const repo = withScenario('mailmap-noreply');

  it('returns the raw identities exactly as committed', async () => {
    const commits = await readCommits(git, repo().dir);
    expect(commits.map((c) => [c.authorName, c.authorEmail])).toEqual([
      ['Ada Legacy', 'ada@users.noreply.github.com'],
      ['ada', '12345+ada@users.noreply.github.com'],
      [ADA.name, ADA.email],
    ]);
  });
});

describe('bots', () => {
  const repo = withScenario('bots');

  it('keeps bot names and noreply emails verbatim', async () => {
    const commits = await readCommits(git, repo().dir);
    expect(commits.map((c) => [c.authorName, c.authorEmail])).toEqual([
      ['github-actions[bot]', '41898282+github-actions[bot]@users.noreply.github.com'],
      ['dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com'],
      [ADA.name, ADA.email],
    ]);
  });
});

describe('weird-paths', () => {
  const repo = withScenario('weird-paths');

  it('round-trips spaces, unicode, newline, tab, record separator and leading dash exactly', async () => {
    const commits = await readCommits(git, repo().dir);
    expect(commits[1]?.files).toEqual([
      file('-leading-dash.txt', 4, 0),
      file('1\t2\tfake-numstat.txt', 7, 0),
      file('new\nline.txt', 3, 0),
      file('record\u001eseparator.txt', 6, 0),
      file('tab\tname.txt', 5, 0),
      file('with space.txt', 1, 0),
      file('ünï/cødé ファイル.md', 2, 0),
    ]);
    expect(commits[0]?.files).toEqual([file('-dash\nand newline.txt', 0, 0, 'new\nline.txt')]);
  });
});

describe('empty-and-root', () => {
  const repo = withScenario('empty-and-root');

  it('handles a root commit, an empty commit with a trailer, and an empty subject', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => [c.sha, c.subject, c.parents.length, c.files.length])).toEqual([
      [r.sha('blank'), '', 1, 0],
      [r.sha('empty'), 'chore: empty', 1, 0],
      [r.sha('root'), 'root', 0, 1],
    ]);
    expect(commits[1]?.coAuthorTrailers).toEqual([`${ADA.name} <${ADA.email}>`]);
  });
});

describe('force-push', () => {
  const repo = withScenario('force-push');

  it('walks only the replacement history', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits.map((c) => c.sha)).toEqual([r.sha('new'), r.sha('base')]);
  });
});

describe('revert', () => {
  const repo = withScenario('revert');

  it('keeps the revert commit with its message-derived subject and negative counts', async () => {
    const r = repo();
    const commits = await readCommits(git, r.dir);
    expect(commits[0]).toMatchObject({ sha: r.sha('revert'), subject: 'Revert "feat: risky"' });
    expect(commits[0]?.files).toEqual([file('a.txt', 0, 2)]);
  });
});
