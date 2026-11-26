import { createFixtureRepo, type FixtureRepo, type FixtureStep } from '@shiplog/git/testing';
import { ADA, BOB, CAT } from '@shiplog/git/testing/scenarios';
import { type FakeGithubData, type FakeUser, fakeUser } from '@shiplog/github/testing';
import { DEPENDABOT } from './acme';

/** Lines `<prefix>1 .. <prefix>n`, one per line. */
const L = (prefix: string, n: number): string =>
  Array.from({ length: n }, (_, i) => `${prefix}${i + 1}\n`).join('');

export const TRIO_REPO = { id: 7007, nodeId: 'R_7007', owner: 'trio', name: 'app' };

export const TRIO_USERS = {
  ada: fakeUser(1, 'ada', { name: 'Ada Lovelace' }),
  bob: fakeUser(2, 'bob', { name: 'Bob Builder' }),
  cat: fakeUser(3, 'cat', { name: 'Cat Coder' }),
  bot: fakeUser(49699333, 'dependabot[bot]', { type: 'Bot' }),
  // Reviews a PR but never commits, and answers a PR with a comment but never reviews.
  rae: fakeUser(5, 'rae', { name: 'Rae Reviewer' }),
  sam: fakeUser(6, 'sam', { name: 'Sam Commenter' }),
};

/** Has no GitHub account that any lookup finds: stays an unlinked person. */
export const ZED = { name: 'Zed Unlinked', email: 'zed@example.com' };

const FMT_FILES = Array.from(
  { length: 20 },
  (_, i) => `src/ui/fmt/f${String(i + 1).padStart(2, '0')}.ts`,
);
const fmtContents = (middle: string): Record<string, string> =>
  Object.fromEntries(FMT_FILES.map((path) => [path, `a\n${middle}\nc\n`]));

const at = (day: number, hour = 9): string => new Date(Date.UTC(2024, 0, day, hour)).toISOString();

/**
 * Six people and a bot over two ISO weeks (2024-01-01 and 2024-01-08). Every number the tests
 * assert is derived by hand from these steps:
 *
 *  c1 ada   Jan 1  README +2 docs, package.json +1 config, handlers +10, view +6, dist/bundle +100
 *                  (generated), 20 files fmt/f01..f20 +3 each (source)
 *  c2 bob   Jan 2  server +8, test +5, handlers +4 -4
 *  c3 ada+bob Jan 3 guide +6 docs, view +3                                  (co-author trailer)
 *  c4 squash by bob (the merger) of PR 1 by cat, co-author ada, Jan 4: search +12, yarn.lock +20
 *  c5 ada   Jan 8  rename handlers -> routes, +2 -2
 *  c6 bob   Jan 9  "style: prettier format": fmt files +1 -1 each (a sweep)
 *  c7 cat   Jan 10 view -2
 *  c8 ada   Jan 11 reverts c7: view +2
 *  c9 bot   Jan 12 package.json +1 -1
 *  c10 zed (unlinked) Jan 12 15:00: src/ui/zed.ts +4
 * PR 2 is reviewed by rae (inline comments) and PR 3 is answered by sam (a comment).
 */
export const TRIO_STEPS: FixtureStep[] = [
  {
    op: 'commit',
    id: 'c1',
    message: 'feat: bootstrap',
    author: ADA,
    at: at(1),
    files: {
      'README.md': L('r', 2),
      'package.json': '{}\n',
      'src/api/handlers.ts': L('h', 10),
      'src/ui/view.ts': L('v', 6),
      'dist/bundle.js': L('b', 100),
      ...fmtContents('b'),
    },
  },
  {
    op: 'commit',
    id: 'c2',
    message: 'feat: add server and tests',
    author: BOB,
    at: at(2),
    files: {
      'src/api/server.ts': L('s', 8),
      'test/server.test.ts': L('t', 5),
      'src/api/handlers.ts': L('h', 6) + L('H', 4),
    },
  },
  {
    op: 'commit',
    id: 'c3',
    message: 'docs: add guide',
    author: ADA,
    at: at(3),
    trailers: [`Co-authored-by: ${BOB.name} <${BOB.email}>`],
    files: { 'docs/guide.md': L('g', 6), 'src/ui/view.ts': L('v', 6) + L('w', 3) },
  },
  { op: 'branch', name: 'feature' },
  {
    op: 'commit',
    id: 'x1',
    message: 'wip search',
    author: CAT,
    at: at(3, 10),
    files: { 'src/ui/search.ts': L('q', 12), 'yarn.lock': L('y', 20) },
  },
  { op: 'checkout', name: 'main' },
  {
    op: 'squash',
    id: 'c4',
    branch: 'feature',
    message: 'feat: search (#1)',
    author: BOB,
    at: at(4),
    trailers: [`Co-authored-by: ${ADA.name} <${ADA.email}>`],
  },
  {
    op: 'rename',
    id: 'c5',
    from: 'src/api/handlers.ts',
    to: 'src/api/routes.ts',
    message: 'refactor: rename handlers',
    author: ADA,
    at: at(8),
    edit: 'h1\nR2\nR3\nh4\nh5\nh6\nH1\nH2\nH3\nH4\n',
  },
  {
    op: 'commit',
    id: 'c6',
    message: 'style: prettier format',
    author: BOB,
    at: at(9),
    files: fmtContents('B'),
  },
  {
    op: 'commit',
    id: 'c7',
    message: 'fix: tune ui',
    author: CAT,
    at: at(10),
    files: { 'src/ui/view.ts': L('v', 6) + L('w', 1) },
  },
  {
    op: 'commit',
    id: 'c8',
    message: 'Revert "fix: tune ui"\n\nThis reverts commit {{c7}}.',
    author: ADA,
    at: at(11),
    files: { 'src/ui/view.ts': L('v', 6) + L('w', 3) },
  },
  {
    op: 'commit',
    id: 'c9',
    message: 'chore(deps): bump left-pad',
    author: DEPENDABOT,
    at: at(12),
    files: { 'package.json': '{"a":1}\n' },
  },
  {
    op: 'commit',
    id: 'c10',
    message: 'feat: add zed util',
    author: ZED,
    at: at(12, 15),
    files: { 'src/ui/zed.ts': L('z', 4) },
  },
];

export function buildTrio(): Promise<FixtureRepo> {
  return createFixtureRepo(TRIO_STEPS);
}

const authors: Record<string, FakeUser> = {
  c1: TRIO_USERS.ada,
  c2: TRIO_USERS.bob,
  c3: TRIO_USERS.ada,
  x1: TRIO_USERS.cat,
  c4: TRIO_USERS.bob,
  c5: TRIO_USERS.ada,
  c6: TRIO_USERS.bob,
  c7: TRIO_USERS.cat,
  c8: TRIO_USERS.ada,
  c9: TRIO_USERS.bot,
};

const iso = (day: number, hour: number): string => at(day, hour);

/** GitHub's view: PR 1 (squash, by cat), PR 2 (docs, reverted landing), PR 3 (open), PR 4 (bot). */
export function trioGithubData(repo: FixtureRepo): FakeGithubData {
  const sha = (id: string) => repo.sha(id);
  const { ada, bob, cat, bot, rae, sam } = TRIO_USERS;
  return {
    repo: TRIO_REPO,
    users: Object.values(TRIO_USERS),
    commits: [
      ...Object.entries(authors).map(([id, author]) => ({ sha: sha(id), author })),
      { sha: sha('c10'), author: null },
    ],
    pullRequests: [
      {
        nodeId: 'PR_1',
        id: 1001,
        number: 1,
        title: 'feat: search',
        state: 'MERGED',
        author: cat,
        mergedBy: bob,
        createdAt: iso(3, 10),
        updatedAt: iso(5, 0),
        mergedAt: iso(4, 15),
        closedAt: iso(4, 15),
        mergeCommitSha: sha('c4'),
        labels: ['enhancement'],
        closingIssues: [{ nodeId: 'I_5', number: 5 }],
        comments: [{ createdAt: iso(3, 12), author: ada }],
        reviews: [
          { id: 601, state: 'COMMENTED', submittedAt: iso(3, 11), body: 'looks ok', author: bob },
          {
            id: 602,
            state: 'CHANGES_REQUESTED',
            submittedAt: iso(3, 13),
            body: 'please add tests for the parser',
            author: bob,
          },
          { id: 603, state: 'APPROVED', submittedAt: iso(4, 9), body: 'LGTM', author: ada },
        ],
        files: [
          { path: 'src/ui/search.ts', additions: 12, deletions: 0 },
          { path: 'yarn.lock', additions: 20, deletions: 0 },
        ],
        commits: [{ sha: sha('x1'), author: cat, messageHeadline: 'wip search' }],
      },
      {
        nodeId: 'PR_2',
        id: 1002,
        number: 2,
        title: 'Fix typo in docs',
        state: 'MERGED',
        author: ada,
        mergedBy: bob,
        createdAt: iso(9, 8),
        updatedAt: iso(9, 13),
        mergedAt: iso(9, 12),
        closedAt: iso(9, 12),
        mergeCommitSha: sha('c7'),
        labels: ['documentation'],
        reviews: [
          {
            id: 605,
            state: 'COMMENTED',
            submittedAt: iso(9, 10),
            body: 'a few nits',
            inlineComments: 2,
            author: rae,
          },
        ],
        files: [{ path: 'docs/guide.md', additions: 1, deletions: 1 }],
      },
      {
        nodeId: 'PR_3',
        id: 1003,
        number: 3,
        title: 'wip: experiment',
        state: 'OPEN',
        author: bob,
        createdAt: iso(10, 10),
        updatedAt: iso(10, 13),
        comments: [{ createdAt: iso(10, 12), author: sam }],
      },
      {
        nodeId: 'PR_4',
        id: 1004,
        number: 4,
        title: 'chore(deps): bump left-pad',
        state: 'MERGED',
        author: bot,
        mergedBy: ada,
        createdAt: iso(12, 8),
        updatedAt: iso(12, 14),
        mergedAt: iso(12, 13),
        closedAt: iso(12, 13),
        mergeCommitSha: sha('c9'),
        reviews: [{ id: 604, state: 'APPROVED', submittedAt: iso(12, 10), body: '', author: cat }],
        files: [{ path: 'package.json', additions: 1, deletions: 1 }],
      },
    ],
    issues: [
      {
        nodeId: 'I_5',
        id: 5005,
        number: 5,
        title: 'Search please',
        state: 'CLOSED',
        stateReason: 'COMPLETED',
        createdAt: iso(1, 0),
        closedAt: iso(4, 14),
        updatedAt: iso(4, 14),
        author: fakeUser(9, 'grace'),
        comments: 2,
        reactions: 1,
        participants: 3,
      },
    ],
  };
}
