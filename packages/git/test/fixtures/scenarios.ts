import type { FixtureRepo, FixtureStep, Person } from '../../src/testing';
import { createFixtureRepo } from '../../src/testing';

export const ADA: Person = { name: 'Ada Lovelace', email: 'ada@example.com' };
export const BOB: Person = { name: 'Bob Builder', email: 'bob@example.com' };
export const CAT: Person = { name: 'Cat Coder', email: 'cat@example.com' };

const lines = (count: number, prefix = 'line'): string =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}\n`).join('');

export interface Scenario {
  description: string;
  /** `{{label}}` inside a commit message is replaced by the sha of that labelled commit. */
  steps: FixtureStep[];
}

export const SCENARIO_NAMES = [
  'linear',
  'renames',
  'copies',
  'binary',
  'merge-commit-pr',
  'squash-coauthors',
  'rebase-merge',
  'formatting-sweep',
  'generated-vendored',
  'mailmap-noreply',
  'bots',
  'weird-paths',
  'empty-and-root',
  'force-push',
  'revert',
] as const;

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export const scenarios: Record<ScenarioName, Scenario> = {
  linear: {
    description: 'three commits by two authors on one branch',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'feat: initial import',
        author: ADA,
        files: { 'README.md': lines(2, 'readme'), 'src/a.ts': lines(3, 'a') },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'fix: tweak a',
        author: BOB,
        files: { 'src/a.ts': 'a 1\nA 2\na 3\nnew 4\nnew 5\n' },
      },
      {
        op: 'commit',
        id: 'c3',
        message: 'test: cover a',
        author: ADA,
        files: { 'test/a.test.ts': lines(4, 'test') },
      },
    ],
  },
  renames: {
    description: 'rename with edit, then a pure rename',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'add module',
        author: ADA,
        files: { 'src/old-name.ts': lines(10) },
      },
      {
        op: 'rename',
        id: 'c2',
        message: 'move and edit',
        author: BOB,
        from: 'src/old-name.ts',
        to: 'src/lib/new-name.ts',
        edit: lines(10).replace('line 5', 'LINE FIVE'),
      },
      {
        op: 'rename',
        id: 'c3',
        message: 'pure rename',
        author: BOB,
        from: 'src/lib/new-name.ts',
        to: 'src/lib/final.ts',
      },
    ],
  },
  copies: {
    description: 'a file copied while the original is modified in the same commit',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'add base',
        author: ADA,
        files: { 'src/base.ts': lines(12) },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'copy base to copy',
        author: BOB,
        files: { 'src/base.ts': `${lines(12)}extra\n`, 'src/copy.ts': lines(12) },
      },
    ],
  },
  binary: {
    description: 'binary files added, changed and removed next to text',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'add logo',
        author: ADA,
        files: {
          'assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]),
          'src/a.ts': lines(2),
        },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'change logo and text',
        author: ADA,
        files: {
          'assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9, 9]),
          'src/a.ts': lines(3),
        },
      },
      { op: 'delete', id: 'c3', message: 'drop logo', author: ADA, paths: ['assets/logo.png'] },
    ],
  },
  'merge-commit-pr': {
    description: 'a PR merged with a merge commit; its branch commits live on the second parent',
    steps: [
      {
        op: 'commit',
        id: 'base',
        message: 'initial',
        author: ADA,
        files: { 'src/a.ts': lines(3) },
      },
      { op: 'branch', name: 'feature' },
      {
        op: 'commit',
        id: 'f1',
        message: 'feat: part one',
        author: BOB,
        files: { 'src/feature.ts': lines(5) },
      },
      {
        op: 'commit',
        id: 'f2',
        message: 'feat: part two',
        author: BOB,
        files: { 'src/feature.ts': lines(7) },
      },
      { op: 'checkout', name: 'main' },
      {
        op: 'commit',
        id: 'm1',
        message: 'docs: notes',
        author: ADA,
        files: { 'NOTES.md': lines(1) },
      },
      {
        op: 'merge',
        id: 'merge',
        branch: 'feature',
        message: 'Merge pull request #1 from bob/feature',
        author: ADA,
      },
    ],
  },
  'squash-coauthors': {
    description: 'a PR squash-merged by a maintainer with Co-authored-by trailers',
    steps: [
      {
        op: 'commit',
        id: 'base',
        message: 'initial',
        author: ADA,
        files: { 'src/a.ts': lines(3) },
      },
      { op: 'branch', name: 'feature' },
      { op: 'commit', message: 'wip', author: BOB, files: { 'src/feature.ts': lines(4) } },
      { op: 'commit', message: 'more wip', author: CAT, files: { 'src/feature.ts': lines(6) } },
      { op: 'checkout', name: 'main' },
      {
        op: 'squash',
        id: 'squash',
        branch: 'feature',
        message: 'feat: add feature (#12)',
        author: ADA,
        trailers: [
          `Co-authored-by: ${BOB.name} <${BOB.email}>`,
          `Co-authored-by: ${CAT.name} <${CAT.email}>`,
        ],
      },
    ],
  },
  'rebase-merge': {
    description: 'a PR rebased onto main and fast-forwarded; authors differ from the committer',
    steps: [
      {
        op: 'commit',
        id: 'base',
        message: 'initial',
        author: ADA,
        files: { 'src/a.ts': lines(3) },
      },
      { op: 'branch', name: 'feature' },
      {
        op: 'commit',
        id: 'f1',
        message: 'feat: one',
        author: BOB,
        files: { 'src/one.ts': lines(2) },
      },
      {
        op: 'commit',
        id: 'f2',
        message: 'feat: two',
        author: BOB,
        files: { 'src/two.ts': lines(3) },
      },
      { op: 'checkout', name: 'main' },
      {
        op: 'commit',
        id: 'm1',
        message: 'chore: unrelated',
        author: ADA,
        files: { 'src/other.ts': lines(1) },
      },
      { op: 'rebaseMerge', id: 'head', branch: 'feature', onto: 'main', committer: ADA },
    ],
  },
  'formatting-sweep': {
    description: 'a repo-wide reformat touching 25 files with one line each',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'add files',
        author: ADA,
        files: Object.fromEntries(
          Array.from({ length: 25 }, (_, i) => [
            `src/f${String(i).padStart(2, '0')}.ts`,
            'const a=1;\n',
          ]),
        ),
      },
      {
        op: 'commit',
        id: 'sweep',
        message: 'style: reformat with prettier',
        author: BOB,
        files: Object.fromEntries(
          Array.from({ length: 25 }, (_, i) => [
            `src/f${String(i).padStart(2, '0')}.ts`,
            'const a = 1;\n',
          ]),
        ),
      },
    ],
  },
  'generated-vendored': {
    description: 'generated, vendored, lockfile and minified paths next to source',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'add everything',
        author: ADA,
        files: {
          '.gitattributes': 'src/api.generated.ts linguist-generated\n',
          'package-lock.json': lines(20, 'lock'),
          'vendor/lib/x.js': lines(5, 'vendored'),
          'src/api.generated.ts': lines(8, 'generated'),
          'dist/bundle.min.js': lines(1, 'min'),
          'src/index.ts': lines(3, 'index'),
        },
      },
    ],
  },
  'mailmap-noreply': {
    description: 'one person under three emails, including GitHub noreply forms, plus a .mailmap',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'with mailmap',
        author: ADA,
        files: {
          '.mailmap': `Ada Lovelace <ada@example.com> <12345+ada@users.noreply.github.com>\n`,
          'src/a.ts': lines(2),
        },
      },
      {
        op: 'commit',
        id: 'c2',
        message: 'new noreply',
        author: { name: 'ada', email: '12345+ada@users.noreply.github.com' },
        files: { 'src/b.ts': lines(2) },
      },
      {
        op: 'commit',
        id: 'c3',
        message: 'legacy noreply',
        author: { name: 'Ada Legacy', email: 'ada@users.noreply.github.com' },
        files: { 'src/c.ts': lines(2) },
      },
    ],
  },
  bots: {
    description: 'commits authored by bots next to a human',
    steps: [
      { op: 'commit', id: 'c1', message: 'human', author: ADA, files: { 'package.json': '{}\n' } },
      {
        op: 'commit',
        id: 'c2',
        message: 'chore(deps): bump left-pad',
        author: {
          name: 'dependabot[bot]',
          email: '49699333+dependabot[bot]@users.noreply.github.com',
        },
        files: { 'package.json': '{"a":1}\n' },
      },
      {
        op: 'commit',
        id: 'c3',
        message: 'chore: update docs',
        author: {
          name: 'github-actions[bot]',
          email: '41898282+github-actions[bot]@users.noreply.github.com',
        },
        files: { 'docs/auto.md': lines(2) },
      },
    ],
  },
  'weird-paths': {
    description: 'spaces, unicode, newline, tab, record separator and leading dash in paths',
    steps: [
      {
        op: 'commit',
        id: 'c1',
        message: 'weird names',
        author: ADA,
        files: {
          'with space.txt': lines(1),
          'ünï/cødé ファイル.md': lines(2),
          'new\nline.txt': lines(3),
          '-leading-dash.txt': lines(4),
          'tab\tname.txt': lines(5),
          'record\u001eseparator.txt': lines(6),
          '1\t2\tfake-numstat.txt': lines(7),
        },
      },
      {
        op: 'rename',
        id: 'c2',
        message: 'rename weird',
        author: ADA,
        from: 'new\nline.txt',
        to: '-dash\nand newline.txt',
      },
    ],
  },
  'empty-and-root': {
    description: 'root commit, an empty commit with a trailer, and a commit with an empty message',
    steps: [
      { op: 'commit', id: 'root', message: 'root', author: ADA, files: { 'a.txt': lines(1) } },
      {
        op: 'commit',
        id: 'empty',
        message: 'chore: empty',
        author: BOB,
        allowEmpty: true,
        trailers: [`Co-authored-by: ${ADA.name} <${ADA.email}>`],
      },
      { op: 'commit', id: 'blank', message: '', author: BOB, allowEmpty: true },
    ],
  },
  'force-push': {
    description: 'history rewritten: `old` is no longer an ancestor of the new head',
    steps: [
      { op: 'commit', id: 'base', message: 'base', author: ADA, files: { 'a.txt': lines(1) } },
      {
        op: 'commit',
        id: 'old',
        message: 'to be dropped',
        author: BOB,
        files: { 'b.txt': lines(2) },
      },
      { op: 'forcePush', to: 'base' },
      {
        op: 'commit',
        id: 'new',
        message: 'replacement',
        author: BOB,
        files: { 'c.txt': lines(3) },
      },
    ],
  },
  revert: {
    description: 'a commit reverted by a later commit',
    steps: [
      { op: 'commit', id: 'c1', message: 'initial', author: ADA, files: { 'a.txt': lines(3) } },
      {
        op: 'commit',
        id: 'bad',
        message: 'feat: risky',
        author: BOB,
        files: { 'a.txt': lines(5) },
      },
      {
        op: 'commit',
        id: 'revert',
        message: 'Revert "feat: risky"\n\nThis reverts commit {{bad}}.',
        author: ADA,
        files: { 'a.txt': lines(3) },
      },
    ],
  },
};

/** Builds a scenario into a fresh tmp repository. Call `dispose()` when done. */
export function buildScenario(name: ScenarioName): Promise<FixtureRepo> {
  return createFixtureRepo(scenarios[name].steps);
}
