import type { FixtureRepo, FixtureStep } from '@shiplog/git/testing';
import { ADA, BOB, CAT, SCENARIO_NAMES, type ScenarioName } from '@shiplog/git/testing/scenarios';
import {
  type FakeCommit,
  type FakeGithubData,
  type FakeUser,
  fakeUser,
} from '@shiplog/github/testing';

export type { ScenarioName };
export { SCENARIO_NAMES };

const lines = (count: number, prefix = 'line'): string =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}\n`).join('');

/** The repository every scenario is published as on the fake GitHub. */
export const SCENARIO_REPO = { id: 9100, nodeId: 'R_9100', owner: 'scenario', name: 'repo' };

const USERS: Record<string, FakeUser> = {
  [ADA.email]: fakeUser(1, 'ada', { name: 'Ada Lovelace' }),
  [BOB.email]: fakeUser(2, 'bob', { name: 'Bob Builder' }),
  [CAT.email]: fakeUser(3, 'cat', { name: 'Cat Coder' }),
  '12345+ada@users.noreply.github.com': fakeUser(12345, 'ada', { name: 'Ada Lovelace' }),
};

/**
 * What the fake GitHub knows about a built repository: the account behind each author email, for
 * every commit in it, so identity resolution finds the same accounts for any state of the history.
 */
export async function githubDataFor(repo: FixtureRepo): Promise<FakeGithubData> {
  const log = await repo.git(['log', '--all', '--no-merges', '--format=%H %ae']);
  const commits: FakeCommit[] = log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, email] = line.split(' ') as [string, string];
      return { sha, author: USERS[email] ?? null };
    });
  return { repo: SCENARIO_REPO, commits, users: Object.values(USERS) };
}

export type AdvanceKind = 'append' | 'config-partial' | 'config-all' | 'rewrite';

export const ADVANCE_KINDS: readonly AdvanceKind[] = [
  'append',
  'config-partial',
  'config-all',
  'rewrite',
];

/** A step list that may depend on the repository as it is after state A (labels, files). */
export type Advance = (repo: FixtureRepo, scenario: ScenarioName) => Promise<FixtureStep[]>;

/** Scenario-specific extras of the `append` advance: edits that fit the files the scenario made. */
const APPEND_EXTRAS: Partial<Record<ScenarioName, FixtureStep[]>> = {
  linear: [
    {
      op: 'commit',
      message: 'fix: edit a again',
      author: CAT,
      files: { 'src/a.ts': lines(6, 'a') },
    },
    {
      op: 'rename',
      message: 'refactor: move a',
      author: BOB,
      from: 'src/a.ts',
      to: 'src/core/a.ts',
    },
  ],
  renames: [
    {
      op: 'rename',
      message: 'move final again',
      author: BOB,
      from: 'src/lib/final.ts',
      to: 'src/lib/again.ts',
      edit: lines(10).replace('line 2', 'LINE TWO'),
    },
  ],
  copies: [
    {
      op: 'commit',
      message: 'copy base again',
      author: CAT,
      files: { 'src/base.ts': `${lines(12)}more\n`, 'src/copy2.ts': lines(12) },
    },
  ],
  binary: [
    {
      op: 'commit',
      message: 'add icon',
      author: ADA,
      files: { 'assets/icon.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 7, 7]) },
    },
  ],
  'formatting-sweep': [
    {
      op: 'commit',
      message: 'style: format everything again with prettier',
      author: CAT,
      files: Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [
          `src/f${String(i).padStart(2, '0')}.ts`,
          'const  a  =  1 ;\n',
        ]),
      ),
    },
  ],
  'generated-vendored': [
    {
      op: 'commit',
      message: 'add more generated and vendored files',
      author: BOB,
      files: {
        'vendor/lib/y.js': lines(4, 'vendored'),
        'src/api2.generated.ts': lines(5, 'generated'),
        'yarn.lock': lines(9, 'lock'),
      },
    },
  ],
  'mailmap-noreply': [
    {
      op: 'commit',
      message: 'one more under the noreply address',
      author: { name: 'ada', email: '12345+ada@users.noreply.github.com' },
      files: { 'src/d.ts': lines(3) },
    },
  ],
  bots: [
    {
      op: 'commit',
      message: 'chore(deps): bump again',
      author: {
        name: 'dependabot[bot]',
        email: '49699333+dependabot[bot]@users.noreply.github.com',
      },
      files: { 'package.json': '{"b":2}\n' },
    },
  ],
  'weird-paths': [
    {
      op: 'commit',
      message: 'more weird names',
      author: BOB,
      files: { 'ünï/another ファイル.md': lines(2), 'quote"d.txt': lines(1) },
    },
  ],
  'empty-and-root': [
    { op: 'commit', message: 'chore: another empty', author: ADA, allowEmpty: true },
  ],
  revert: [
    {
      op: 'commit',
      message: 'Revert "initial"\n\nThis reverts commit {{c1}}.',
      author: BOB,
      files: { 'a.txt': lines(1) },
    },
  ],
};

/** New commits: a plain one, a merge commit PR, a squash with co-authors, plus scenario extras. */
const append: Advance = async (_repo, scenario) => {
  const extras = APPEND_EXTRAS[scenario] ?? [];
  return [
    ...extras,
    {
      op: 'commit',
      message: 'feat: new work after the first analysis',
      author: BOB,
      files: { 'src/refresh/new.ts': lines(5, 'new'), 'docs/refresh.md': lines(2, 'doc') },
    },
    { op: 'branch', name: 'refresh-topic' },
    {
      op: 'commit',
      message: 'feat: topic part one',
      author: CAT,
      files: { 'src/refresh/topic.ts': lines(4, 'topic') },
    },
    {
      op: 'commit',
      message: 'test: topic part two',
      author: CAT,
      files: { 'test/refresh/topic.test.ts': lines(3, 'tt') },
    },
    { op: 'checkout', name: 'main' },
    {
      op: 'commit',
      message: 'docs: main moves on',
      author: ADA,
      files: { 'NOTES-refresh.md': lines(1) },
    },
    {
      op: 'merge',
      branch: 'refresh-topic',
      message: 'Merge pull request #90 from cat/refresh-topic',
      author: ADA,
    },
    { op: 'branch', name: 'refresh-squash' },
    {
      op: 'commit',
      message: 'wip squash',
      author: BOB,
      files: { 'src/refresh/squashed.ts': lines(6, 'sq') },
    },
    { op: 'checkout', name: 'main' },
    {
      op: 'squash',
      branch: 'refresh-squash',
      message: 'feat: squashed work (#91)',
      author: ADA,
      trailers: [`Co-authored-by: ${BOB.name} <${BOB.email}>`],
    },
  ];
};

/** A file of the repository that is plain text with an ordinary name, for marker edits. */
async function textFile(repo: FixtureRepo): Promise<{ path: string; content: string } | null> {
  const list = await repo.git(['ls-tree', '-r', '--name-only', 'HEAD']);
  for (const path of list.split('\n')) {
    if (!/^[\w./-]+$/.test(path) || /\.(png|lock)$|^\.|package-lock/.test(path)) continue;
    const content = await repo.git(['show', `HEAD:${path}`]);
    if (!content.includes('\u0000') && content.length > 0) return { path, content };
  }
  return null;
}

/** Everything the first analysis could not have known: HEAD files that classify old commits. */
const configPartial: Advance = async (repo) => {
  const target = await textFile(repo);
  const first = Object.values(repo.shas)[0];
  const files: Record<string, string> = {
    // The first commit becomes a blame-ignore sweep.
    '.git-blame-ignore-revs': first ? `${first}\n` : '\n',
    '.mailmap': 'Ada Lovelace <ada@example.com> <ada.legacy@example.com>\n',
  };
  // An existing file gains a generated marker: its old changes become `generated`.
  if (target) files[target.path] = `// @generated by a tool\n${target.content}`;
  return [
    {
      op: 'commit',
      message: 'chore: generated marker, ignore list and mailmap',
      author: ADA,
      files,
    },
    {
      op: 'commit',
      message: 'feat: work after the config change',
      author: BOB,
      files: { 'src/refresh/after.ts': lines(3, 'after') },
    },
  ];
};

/** `.gitattributes` and `.mailmap` change: every stored classification may differ. */
const configAll: Advance = async (): Promise<FixtureStep[]> => [
  {
    op: 'commit',
    message: 'chore: attributes and mailmap',
    author: ADA,
    files: {
      '.gitattributes': '*.ts linguist-vendored\n*.md linguist-documentation\n',
      '.mailmap': 'Bob Builder <bob@example.com> <bobby@example.com>\n',
    },
  },
  {
    op: 'commit',
    message: 'fix: typed change after attributes',
    author: CAT,
    files: { 'src/refresh/typed.ts': lines(4, 'typed') },
  },
];

/** A force-push back to the first commit, then new work on top of the rewritten history. */
const rewrite: Advance = async (repo): Promise<FixtureStep[]> => {
  const to = Object.keys(repo.shas)[0];
  return [
    ...(to ? [{ op: 'forcePush' as const, to }] : []),
    {
      op: 'commit',
      message: 'feat: replacement work after the force-push',
      author: BOB,
      files: { 'src/refresh/replacement.ts': lines(5, 'repl') },
    },
    { op: 'branch', name: 'refresh-after-rewrite' },
    {
      op: 'commit',
      message: 'feat: branch after rewrite',
      author: CAT,
      files: { 'src/refresh/branch.ts': lines(3, 'br') },
    },
    { op: 'checkout', name: 'main' },
    {
      op: 'merge',
      branch: 'refresh-after-rewrite',
      message: 'Merge pull request #92 from cat/refresh-after-rewrite',
      author: ADA,
    },
  ];
};

export const ADVANCES: Record<AdvanceKind, Advance> = {
  append,
  'config-partial': configPartial,
  'config-all': configAll,
  rewrite,
};
