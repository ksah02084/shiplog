import { createHash } from 'node:crypto';
import {
  busFactor,
  COUNTED_CLASSES,
  classifyPath,
  isOutlier,
  type PrKind,
  parseGitattributes,
  type RunWarning,
  riskFor,
  SINGLE_OWNER_MIN_LINES,
} from '@shiplog/core';
import { between, eq, like, or } from 'drizzle-orm';
import type { Db } from '../client';
import type { RunStageName } from '../schema';
import {
  issues,
  people,
  prCommits,
  prFiles,
  prIssueLinks,
  prReviews,
  prSummaries,
  pullRequests,
  repoNames,
  repos,
  runAreaPersonStats,
  runAreaPersonWeekly,
  runAreas,
  runEvents,
  runFeatureClusters,
  runFiles,
  runPersonNarratives,
  runPersonStats,
  runPersonWeekly,
  runPrCredits,
  runPrs,
  runRepoStats,
  runRepoWeekly,
  runs,
} from '../schema';
import {
  buildIssue,
  buildPerson,
  buildPrCommit,
  buildPrFile,
  buildPrIssueLink,
  buildPrReview,
  buildPrSummary,
  buildPullRequest,
  buildRepo,
  buildRepoName,
  buildRun,
  buildRunArea,
  buildRunAreaPersonStats,
  buildRunAreaPersonWeekly,
  buildRunEvent,
  buildRunFeatureCluster,
  buildRunFile,
  buildRunPersonNarrative,
  buildRunPersonStats,
  buildRunPersonWeekly,
  buildRunPr,
  buildRunPrCredit,
  buildRunRepoStats,
  fakeSha,
} from './factories';
import { resetDemoProfiles, seedDemoProfiles } from './seed-profiles';

// Deterministic demo dataset: one public repository (`demo/shiplog-demo`) plus two small ones
// (`seed-profiles.ts`: a public docs repository and a private one), twelve people (ten
// humans, one bot, one unlinked identity), two ready runs (an older snapshot and the current one)
// with every `run_*` table populated. Re-running replaces the previous demo data and touches nothing
// else. Numbers are consistent with each other (weekly rows add up to person totals, ownership
// shares to 1) but invented; the seed is for local development, screenshots and e2e tests.
// It exercises every element of the area and pull request pages (Task 13): a module nested in a
// module, directories named with a space, non-ASCII letters, `#`, `%`, dots and a non-UTF-8 byte
// (see `DEMO_SPECIAL_DIRS`), a bot that holds lines, PR files (counted, lockfile, generated,
// binary, outlier), co-authored PRs, a merger who is not credited, substantive reviews, closed
// and open linked issues, an open and a closed PR, and a PR body that no page may show.

export const DEMO_OWNER = 'demo';
export const DEMO_NAME = 'shiplog-demo';
/** An earlier name of the demo repository, kept in `repo_names`. */
export const DEMO_LEGACY_NAME = 'shiplog-demo-legacy';
export const DEMO_REPO_ID = 910_000_001;
export const DEMO_PREVIOUS_RUN_ID = '01900000-0000-7000-8000-000000000001';
export const DEMO_CURRENT_RUN_ID = '01900000-0000-7000-8000-000000000002';

const PERSON_ID_BASE = 910_100_000;
const UNLINKED_KEY = 'demo-unlinked-key';
const TOTAL_WEEKS = 26;
const PREVIOUS_WEEKS = 20;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
// A Monday; every week key is an ISO week Monday (DATA_MODEL 8).
const FIRST_WEEK_MS = Date.UTC(2025, 8, 1);

type Home = 'web' | 'core' | 'docs';

interface Member {
  login: string | null;
  name: string;
  kind: 'user' | 'bot' | 'unlinked';
  weight: number;
  startWeek: number;
  home: Home;
}

const ROSTER: readonly Member[] = [
  { login: 'ada-l', name: 'Ada Lovelace', kind: 'user', weight: 10, startWeek: 0, home: 'web' },
  { login: 'grace-h', name: 'Grace Hopper', kind: 'user', weight: 8, startWeek: 0, home: 'core' },
  { login: 'linus-t', name: 'Linus Torvalds', kind: 'user', weight: 7, startWeek: 0, home: 'core' },
  {
    login: 'margaret-h',
    name: 'Margaret Hamilton',
    kind: 'user',
    weight: 5,
    startWeek: 2,
    home: 'web',
  },
  {
    login: 'dennis-r',
    name: 'Dennis Ritchie',
    kind: 'user',
    weight: 4,
    startWeek: 4,
    home: 'core',
  },
  {
    login: 'barbara-l',
    name: 'Barbara Liskov',
    kind: 'user',
    weight: 3,
    startWeek: 6,
    home: 'docs',
  },
  { login: 'ken-t', name: 'Ken Thompson', kind: 'user', weight: 3, startWeek: 8, home: 'core' },
  { login: 'radia-p', name: 'Radia Perlman', kind: 'user', weight: 2, startWeek: 12, home: 'web' },
  { login: 'tim-bl', name: 'Tim Berners-Lee', kind: 'user', weight: 2, startWeek: 18, home: 'web' },
  {
    login: 'frances-a',
    name: 'Frances Allen',
    kind: 'user',
    weight: 1,
    startWeek: 21,
    home: 'core',
  },
  {
    login: 'dependabot[bot]',
    name: 'dependabot[bot]',
    kind: 'bot',
    weight: 1,
    startWeek: 0,
    home: 'core',
  },
  {
    login: null,
    name: 'Unlinked Contributor',
    kind: 'unlinked',
    weight: 1,
    startWeek: 10,
    home: 'docs',
  },
];

/** Share of a person's activity (and of their ownership) per area, by home area. */
const AFFINITY: Record<Home, { web: number; core: number; docs: number }> = {
  web: { web: 0.75, core: 0.2, docs: 0.05 },
  core: { web: 0.2, core: 0.75, docs: 0.05 },
  docs: { web: 0.1, core: 0.1, docs: 0.8 },
};

const PR_KINDS: readonly PrKind[] = [
  'feat',
  'fix',
  'feat',
  'refactor',
  'fix',
  'chore',
  'docs',
  'test',
  'perf',
  'other',
];
const TOPICS = [
  'activity strip',
  'weekly digest',
  'review queue',
  'bus factor card',
  'range picker',
  'ownership bar',
  'export button',
  'search index',
  'theme tokens',
  'status route',
];

/** A realistic 40-character commit SHA derived from a label, so the demo does not show runs of zeros. */
const demoSha = (label: string): string =>
  createHash('sha1').update(`shiplog-demo:${label}`).digest('hex');

/** Small seeded PRNG so every run of the seed produces identical rows. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const weekDate = (index: number) => new Date(FIRST_WEEK_MS + index * WEEK_MS);
const weekKey = (index: number) => weekDate(index).toISOString().slice(0, 10);

interface Activity {
  member: number;
  week: number;
  commits: number;
  added: number;
  deleted: number;
  prKinds: PrKind[];
  reviews: number;
  approvals: number;
}

interface DemoPr {
  number: number;
  kind: PrKind;
  author: number;
  coauthor: number | null;
  week: number;
  mergedAt: Date;
  title: string;
  home: Home;
}

function generateActivity(): Activity[] {
  const rand = mulberry32(20260301);
  const rows: Activity[] = [];
  ROSTER.forEach((member, index) => {
    for (let week = member.startWeek; week < TOTAL_WEEKS; week += 1) {
      if (rand() > 0.35 + member.weight * 0.06) continue;
      const commits = 1 + Math.floor(rand() * member.weight);
      const added = Math.round(commits * (30 + rand() * 90));
      const prCount =
        member.kind === 'bot' ? 1 : Math.floor(rand() * Math.min(member.weight, 4) * 0.7);
      const prKinds = Array.from({ length: prCount }, (_, n) => {
        const kind = PR_KINDS[(week + index + n) % PR_KINDS.length];
        return kind ?? 'other';
      });
      const reviews = member.kind === 'user' ? Math.floor(rand() * member.weight * 0.5) : 0;
      rows.push({
        member: index,
        week,
        commits,
        added,
        deleted: Math.round(added * 0.4),
        prKinds,
        reviews,
        approvals: member.kind === 'user' ? Math.floor(rand() * 3) : 0,
      });
    }
  });
  return shapeRoles(rows);
}

/** Roster index of the reviewer-first person (Barbara Liskov) and of the unlinked contributor. */
const REVIEWER_FIRST = 5;
const UNLINKED_MEMBER = 11;

/**
 * Gives two people a distinct profile, deterministically and after the random draw so nobody
 * else's rows move: Barbara reviews far more than she merges (the reviewer-first profile), and the
 * unlinked contributor opens no PR at all: their only credit is as co-author (see `generatePrs`).
 */
function shapeRoles(rows: Activity[]): Activity[] {
  for (const row of rows) {
    if (row.member === REVIEWER_FIRST) {
      row.prKinds = row.week % 6 === 0 ? ['docs'] : [];
      row.reviews = 2 + (row.week % 3);
      row.approvals = 1 + (row.week % 2);
    } else if (row.member === UNLINKED_MEMBER) {
      row.prKinds = [];
      row.reviews = 0;
      row.approvals = 0;
    } else {
      // Everyone else reviews less than they merge, so they are not reviewer-first.
      row.reviews = Math.floor(row.reviews / 3);
    }
  }
  return rows;
}

function generatePrs(activity: readonly Activity[]): DemoPr[] {
  const prs: DemoPr[] = [];
  let number = 0;
  const ordered = [...activity].sort((a, b) => a.week - b.week || a.member - b.member);
  // Who is active in which week: a co-author must have an activity row that week, so weekly
  // rollups and PR credits agree.
  const active = new Set(ordered.map((row) => `${row.member}:${row.week}`));
  // The unlinked contributor is co-author of one PR (without another co-author) in each week they
  // are active, so they have credited merged PRs but never opened one.
  const unlinkedWeeks = new Set<number>();
  for (const row of ordered) {
    const member = ROSTER[row.member];
    if (!member) continue;
    for (const kind of row.prKinds) {
      number += 1;
      const topic = TOPICS[number % TOPICS.length] ?? 'thing';
      const coauthor =
        number % 5 === 0 && member.kind !== 'bot'
          ? Array.from({ length: 9 }, (_, step) => (row.member + 1 + step) % 10).find(
              (candidate) => candidate !== row.member && active.has(`${candidate}:${row.week}`),
            )
          : undefined;
      const unlinkedCoauthor =
        coauthor === undefined &&
        member.kind !== 'bot' &&
        active.has(`${UNLINKED_MEMBER}:${row.week}`) &&
        !unlinkedWeeks.has(row.week);
      if (unlinkedCoauthor) unlinkedWeeks.add(row.week);
      prs.push({
        number,
        kind,
        author: row.member,
        coauthor: unlinkedCoauthor ? UNLINKED_MEMBER : (coauthor ?? null),
        week: row.week,
        mergedAt: new Date(
          weekDate(row.week).getTime() + ((number % 4) + 1) * DAY_MS + 12 * 3_600_000,
        ),
        title: kind === 'other' ? `Update ${topic}` : `${kind}: ${topic}`,
        home: member.home,
      });
    }
  }
  return prs;
}

/**
 * Directories of the demo with awkward names, all under `docs/`: a space, non-ASCII letters, `#`,
 * `%`, dots, all of them at once, a name that looks like an escape sequence and a path that was
 * not valid UTF-8 (stored C-quoted, `caf\351`). They exercise area addresses, links and LIKE
 * patterns end to end.
 */
export const DEMO_SPECIAL_DIRS = [
  'docs/Release Notes',
  'docs/日本語-café',
  'docs/c#',
  'docs/100%',
  'docs/v1.2.3',
  'docs/a b#c%d.e_f',
  // Looks like an escape sequence: the link writes it `save%2520as`, and it must not be decoded twice.
  'docs/save%20as',
  // A decoy: an unescaped `docs/100%/%` pattern would match this directory's files too.
  'docs/100x',
  'docs/caf\\351',
] as const;

/** The file each special directory holds. */
const SPECIAL_FILES = DEMO_SPECIAL_DIRS.map((dir, index) => `${dir}/page-${index + 1}.md`);

/** HEAD files of the repository by class: the nine of the first demo, the nested module's two and the special pages. */
const HEAD_FILES_BY_CLASS = { source: 3, test: 2, docs: 2 + SPECIAL_FILES.length, config: 4 };
const ROOT_FILE_COUNT = 9 + 2 + SPECIAL_FILES.length;

interface DemoPrFile {
  path: string;
  additions: number;
  deletions: number;
}

const NO_ATTRIBUTES = parseGitattributes('');
const classOf = (path: string) =>
  classifyPath(path, { attributes: NO_ATTRIBUTES, generatedPaths: new Set() });

/**
 * The files of a PR: the ones of its home area, plus, by number, the ones that exercise the PR
 * page (a file of the nested module, a lockfile, generated output, an image that sits in a
 * directory the repository no longer has, an outlier and a file of the legacy module).
 */
function filesOf(pr: DemoPr): DemoPrFile[] {
  const size = 20 + (pr.number % 40);
  const file = (path: string, additions = size, deletions = 3 + (pr.number % 7)): DemoPrFile => ({
    path,
    additions,
    deletions,
  });
  const files: DemoPrFile[] =
    pr.home === 'web'
      ? [file('apps/web/src/app.ts'), file('apps/web/src/app.test.ts', 10 + (pr.number % 15), 2)]
      : pr.home === 'core'
        ? [file('packages/core/src/index.ts'), file('packages/core/src/index.test.ts', 12, 1)]
        : [file(SPECIAL_FILES[pr.number % SPECIAL_FILES.length] ?? 'docs/guide.md')];
  if (pr.home === 'web' && pr.number % 6 === 0)
    files.push(file('apps/web/widgets/widget.ts', 31, 4));
  // Some PRs of any area also edit a page in one of the awkwardly named directories.
  if (pr.number % 4 === 1) {
    files.push(
      file(SPECIAL_FILES[(pr.number >> 2) % SPECIAL_FILES.length] ?? 'docs/guide.md', 12, 2),
    );
  }
  if (pr.number % 9 === 0) files.push(file('pnpm-lock.yaml', 240, 180));
  if (pr.number % 13 === 0) files.push(file('packages/core/dist/index.js', 900, 850));
  if (pr.number % 17 === 0) files.push(file('docs/img/logo.png', 0, 0));
  if (pr.number % 19 === 0) files.push(file('apps/web/src/table.ts', 6200, 0));
  if (pr.number % 23 === 0) files.push(file('packages/legacy/old.ts', 14, 9));
  if (pr.number % 5 === 0 && pr.home !== 'docs') files.push(file('README.md', 6, 1));
  return files;
}

/** The module of a path, by prefix, deepest first: the nested module, web, core, legacy; else root. */
function moduleOf(path: string): number {
  const prefixes: readonly (readonly [string, number])[] = [
    ['apps/web/widgets/', WIDGETS_AREA_ID],
    ['apps/web/', 2],
    ['packages/core/', 4],
    ['packages/legacy/', 8],
  ];
  return prefixes.find(([prefix]) => path.startsWith(prefix))?.[1] ?? 0;
}

/**
 * What `summarizePrFiles` derives from a PR's files (METRICS 8.4): effective lines (counted,
 * non-outlier additions and deletions), the modules touched and the one with the most lines.
 */
function summarizeFiles(files: readonly DemoPrFile[]): {
  linesEffective: number;
  moduleAreaIds: number[];
  primaryAreaId: number | null;
} {
  const byModule = new Map<number, number>();
  let linesEffective = 0;
  for (const file of files) {
    const fileClass = classOf(file.path);
    if (!COUNTED_CLASSES.has(fileClass)) continue;
    const lines = isOutlier({ fileClass, additions: file.additions, deletions: file.deletions })
      ? 0
      : file.additions + file.deletions;
    linesEffective += lines;
    byModule.set(moduleOf(file.path), (byModule.get(moduleOf(file.path)) ?? 0) + lines);
  }
  const ranked = [...byModule].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return {
    linesEffective,
    moduleAreaIds: [...byModule.keys()].sort((a, b) => a - b),
    primaryAreaId: ranked[0]?.[0] ?? null,
  };
}

/** PRs that were never merged (numbers above every merged one). */
const UNMERGED_PRS = [
  { number: 901, state: 'open' as const, title: 'feat: draft the export dialog' },
  { number: 902, state: 'closed' as const, title: 'chore: try an alternative bundler' },
];

interface DemoReview {
  /** The reviewer's roster index. */
  member: number;
  prNumber: number;
  week: number;
  /** An approval without a substantive review, instead of a substantive review. */
  approval: boolean;
  at: Date;
}

/**
 * Gives each activity row's substantive reviews and approvals to real PRs of other people, so the
 * reviews table, the first-responder marks and the weekly rollup agree. Clamps `row.reviews` and
 * `row.approvals` to the PRs that were available. A review is submitted inside its activity week.
 */
function assignReviews(activity: Activity[], prs: readonly DemoPr[]): DemoReview[] {
  const reviews: DemoReview[] = [];
  const reviewed = new Map<number, Set<number>>();
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  const ordered = [...activity].sort((a, b) => a.week - b.week || a.member - b.member);
  const submittedAt = (week: number, prNumber: number, approval: boolean) =>
    new Date(
      Math.max(
        weekDate(week).getTime() + 2 * DAY_MS + 9 * 3_600_000,
        (byNumber.get(prNumber)?.mergedAt.getTime() ?? 0) - DAY_MS,
      ) + (approval ? 3_600_000 : 0),
    );
  for (const row of ordered) {
    const seen = reviewed.get(row.member) ?? new Set<number>();
    reviewed.set(row.member, seen);
    const give = (count: number, approval: boolean, offset: number) => {
      const candidates = prs.filter(
        (pr) =>
          pr.week <= row.week &&
          pr.author !== row.member &&
          ROSTER[pr.author]?.kind !== 'bot' &&
          !seen.has(pr.number),
      );
      const take = Math.min(count, candidates.length);
      for (let n = 0; n < take; n += 1) {
        const pick = candidates[(row.week * 7 + row.member + n * 3 + offset) % candidates.length];
        if (!pick || seen.has(pick.number)) continue;
        seen.add(pick.number);
        reviews.push({
          member: row.member,
          prNumber: pick.number,
          week: row.week,
          approval,
          at: submittedAt(row.week, pick.number, approval),
        });
      }
    };
    give(row.reviews, false, 0);
    give(row.approvals, true, 5);
    const mine = reviews.filter((r) => r.member === row.member && r.week === row.week);
    row.reviews = mine.filter((r) => !r.approval).length;
    row.approvals = mine.filter((r) => r.approval).length;
  }
  return reviews;
}

/**
 * The first responder of each PR: its earliest review, ties to the lower roster index. Returns the
 * review (reviewer and time) per PR number.
 */
function firstResponders(reviews: readonly DemoReview[]): Map<number, DemoReview> {
  const first = new Map<number, DemoReview>();
  for (const review of reviews) {
    const current = first.get(review.prNumber);
    if (
      !current ||
      review.at.getTime() < current.at.getTime() ||
      (review.at.getTime() === current.at.getTime() && review.member < current.member)
    ) {
      first.set(review.prNumber, review);
    }
  }
  return first;
}

/** PRs that close an issue (every seventh human-authored one) and the issue they close. */
const ISSUE_BASE = 1000;
const closesIssue = (pr: DemoPr) => pr.number % 7 === 0 && ROSTER[pr.author]?.kind !== 'bot';
/** METRICS 4.4: `min(5, 1 + log2(1 + comments + reactions + max(0, participants - 1)))`. */
function issueWeight(pr: DemoPr): number {
  const engagement = (pr.number % 5) + (pr.number % 3) + (pr.number % 3);
  return Math.min(5, 1 + Math.log2(1 + engagement));
}
/** Every eleventh PR was later reverted. */
const isReverted = (pr: DemoPr) => pr.number % 11 === 0;

interface OwnerRow {
  member: number;
  lines: number;
}

/** Surviving lines per person in a module: affinity times weight, bots excluded. */
function ownersOf(area: 'web' | 'core', attributed: number): OwnerRow[] {
  const raw = ROSTER.map((member, index) => ({
    member: index,
    weight: member.kind === 'bot' ? 0 : member.weight ** 2 * AFFINITY[member.home][area] ** 1.5,
  }));
  const total = sum(raw.map((row) => row.weight));
  return raw
    .filter((row) => row.weight > 0)
    .map((row) => ({ member: row.member, lines: (row.weight / total) * attributed }));
}

const ATTRIBUTED_SHARE = 0.92;
/**
 * The bot (dependabot) holds a few lines of the core subtree: they count towards the area's
 * attributed lines (and show as the "automated contributors" row) but never rank as an owner.
 */
const BOT_OWNER: OwnerRow = { member: 10, lines: 24 };
/** Roster index of the sole owner of the orphaned legacy module (Dennis Ritchie). */
const LEGACY_OWNER = 4;
const AREA_LINES = { web: 1200, core: 2000, legacy: 350 } as const;
/**
 * A module nested in `apps/web` (`apps/web/widgets`): its 200 lines are part of the web subtree,
 * so the web module's own files hold the other 1000. The subtree figures (and everything that
 * adds up over the repository) stay as they were.
 */
const WIDGETS_LINES = 200;
const WEB_OWN_LINES = AREA_LINES.web - WIDGETS_LINES;
/** Area ids that the first version of the demo did not have. */
const WIDGETS_AREA_ID = 9;
/** The awkwardly named docs directories take the ids from here, in `DEMO_SPECIAL_DIRS` order. */
const SPECIAL_AREA_BASE = 10;

/**
 * Who holds the nested module's lines (92% of its 200 are attributed). Spread over six people, so
 * unlike the web module around it (one owner holds most of it) it has a bus factor of 2.
 */
const WIDGET_OWNERS: readonly OwnerRow[] = [
  { member: 3, lines: 60 },
  { member: 0, lines: 40 },
  { member: 1, lines: 30 },
  { member: 2, lines: 25 },
  { member: 7, lines: 15 },
  { member: 8, lines: 14 },
];

/** The web subtree's owners split into the module's own files and the nested module's. */
function splitWeb(web: readonly OwnerRow[]): { own: OwnerRow[]; nested: OwnerRow[] } {
  const nestedOf = new Map(WIDGET_OWNERS.map((owner) => [owner.member, owner.lines]));
  return {
    own: web.map((owner) => ({
      member: owner.member,
      lines: Math.max(0, owner.lines - (nestedOf.get(owner.member) ?? 0)),
    })),
    nested: WIDGET_OWNERS.filter((owner) => web.some((row) => row.member === owner.member)),
  };
}

interface AreaOwnership {
  web: OwnerRow[];
  core: OwnerRow[];
}

function buildOwnership(): AreaOwnership {
  return {
    web: ownersOf('web', AREA_LINES.web * ATTRIBUTED_SHARE),
    core: ownersOf('core', AREA_LINES.core * ATTRIBUTED_SHARE),
  };
}

/**
 * Per roster member: the modules they own most of, and the modules whose knowledge rests on them
 * alone (bus factor 1 and big enough, METRICS 7.2). Mirrors how `insertAreas` ranks owners.
 */
function moduleKnowledge(
  ownership: AreaOwnership,
  active: ReadonlySet<number>,
): { topOwned: Map<number, number>; sole: Map<number, number> } {
  const topOwned = new Map<number, number>();
  const sole = new Map<number, number>();
  const modules = [
    // The web module's own files, and the module nested in it.
    { lines: WEB_OWN_LINES, owners: splitWeb(ownership.web).own },
    { lines: WIDGETS_LINES, owners: splitWeb(ownership.web).nested },
    { lines: AREA_LINES.core, owners: ownership.core },
    {
      lines: AREA_LINES.legacy,
      owners: [
        { member: LEGACY_OWNER, lines: 258 },
        { member: LEGACY_OWNER + 3, lines: 42 },
      ],
    },
  ];
  for (const module of modules) {
    const owners = module.owners
      .filter((owner) => active.has(owner.member))
      .sort((a, b) => b.lines - a.lines || a.member - b.member);
    const top = owners[0];
    if (!top) continue;
    topOwned.set(top.member, (topOwned.get(top.member) ?? 0) + 1);
    const factor = busFactor(
      owners.map((owner) => ({ personId: owner.member, lines: owner.lines })),
    );
    if (factor === 1 && module.lines >= SINGLE_OWNER_MIN_LINES) {
      sole.set(top.member, (sole.get(top.member) ?? 0) + 1);
    }
  }
  return { topOwned, sole };
}

const ALL_STAGES: readonly RunStageName[] = [
  'cloning',
  'scanning_history',
  'resolving_identities',
  'fetching_github',
  'aggregating',
  'analyzing_ownership',
  'summarizing',
];

async function resetDemo(db: Db): Promise<void> {
  // Deleting the repository cascades to its runs and every `run_*` table.
  await db.delete(repos).where(eq(repos.id, DEMO_REPO_ID));
  await resetDemoProfiles(db);
  await db
    .delete(people)
    .where(
      or(
        between(people.githubUserId, PERSON_ID_BASE, PERSON_ID_BASE + 99),
        like(people.unlinkedKey, 'demo-%'),
      ),
    );
}

async function insertPeople(db: Db): Promise<number[]> {
  const ids: number[] = [];
  for (const [index, member] of ROSTER.entries()) {
    const [row] = await db
      .insert(people)
      .values(
        buildPerson({
          kind: member.kind,
          githubUserId: member.kind === 'unlinked' ? null : PERSON_ID_BASE + index,
          login: member.login,
          displayName: member.name,
          avatarUrl: null,
          unlinkedKey: member.kind === 'unlinked' ? UNLINKED_KEY : null,
        }),
      )
      .returning({ id: people.id });
    if (!row) throw new Error('seed: person insert returned no row');
    ids.push(row.id);
  }
  return ids;
}

interface RunSpec {
  runId: string;
  weeks: number;
  finishedAt: Date;
  headSha: string;
  status: 'ready' | 'partial';
  ownershipMethod: 'full' | 'sampled';
  ownershipCoverage: number;
  warnings: RunWarning[];
}

async function insertRun(db: Db, spec: RunSpec): Promise<void> {
  const startedAt = new Date(spec.finishedAt.getTime() - 20 * 60_000);
  const stage = (offset: number) => ({
    status: 'done' as const,
    startedAt: new Date(startedAt.getTime() + offset * 180_000).toISOString(),
    finishedAt: new Date(startedAt.getTime() + (offset + 1) * 180_000).toISOString(),
    attempts: 1,
  });
  await db.insert(runs).values(
    buildRun({
      id: spec.runId,
      repoId: DEMO_REPO_ID,
      requestedOwner: DEMO_OWNER,
      requestedName: DEMO_NAME,
      requestedKey: `${DEMO_OWNER}/${DEMO_NAME}`,
      status: spec.status,
      stage: 'summarizing',
      stages: Object.fromEntries(ALL_STAGES.map((name, i) => [name, stage(i)])),
      headSha: spec.headSha,
      githubSyncedAt: spec.finishedAt,
      ownershipMethod: spec.ownershipMethod,
      ownershipCoverage: spec.ownershipCoverage,
      warnings: spec.warnings,
      llmProvider: 'seed',
      llmFastModel: 'seed-fast',
      llmSmartModel: 'seed-smart',
      createdAt: new Date(startedAt.getTime() - 60_000),
      startedAt,
      finishedAt: spec.finishedAt,
    }),
  );
  await db.insert(runEvents).values(
    ALL_STAGES.flatMap((name, i) => [
      buildRunEvent({
        runId: spec.runId,
        at: new Date(startedAt.getTime() + i * 180_000),
        stage: name,
        code: 'stage_started',
        message: `${name} started`,
      }),
      buildRunEvent({
        runId: spec.runId,
        at: new Date(startedAt.getTime() + (i + 1) * 180_000),
        stage: name,
        code: 'stage_finished',
        message: `${name} finished`,
      }),
    ]),
  );
}

/**
 * Replaces the demo repository (`demo/shiplog-demo`) with the deterministic dataset and returns
 * its ids. Safe to run repeatedly and against a database that holds other data.
 */
export async function seedDemo(db: Db): Promise<{
  repoId: number;
  previousRunId: string;
  currentRunId: string;
  personIds: number[];
}> {
  await resetDemo(db);
  const personIds = await insertPeople(db);

  await db.insert(repos).values(
    buildRepo({
      id: DEMO_REPO_ID,
      nodeId: `R_${DEMO_REPO_ID}`,
      owner: DEMO_OWNER,
      name: DEMO_NAME,
      description: 'A small demo repository used for local development and screenshots.',
      primaryLanguage: 'TypeScript',
      ghCreatedAt: new Date('2025-08-15T09:00:00Z'),
      ghPushedAt: new Date('2026-02-27T16:00:00Z'),
    }),
  );
  // The repository was renamed once: both names resolve to it (repo_names keeps the old one).
  await db.insert(repoNames).values(
    [DEMO_NAME, DEMO_LEGACY_NAME].map((nameLower) =>
      buildRepoName({
        repoId: DEMO_REPO_ID,
        ownerLower: DEMO_OWNER,
        nameLower,
        lastSeenAt: new Date('2026-03-02T12:00:00Z'),
      }),
    ),
  );

  const activity = generateActivity();
  const prs = generatePrs(activity);
  const reviews = assignReviews(activity, prs);
  const ownership = buildOwnership();

  const specs: RunSpec[] = [
    {
      runId: DEMO_PREVIOUS_RUN_ID,
      weeks: PREVIOUS_WEEKS,
      finishedAt: new Date('2026-01-19T10:00:00Z'),
      headSha: demoSha('head-1'),
      status: 'ready',
      ownershipMethod: 'full',
      ownershipCoverage: 1,
      warnings: [],
    },
    {
      runId: DEMO_CURRENT_RUN_ID,
      weeks: TOTAL_WEEKS,
      finishedAt: new Date('2026-03-02T12:00:00Z'),
      headSha: demoSha('head-2'),
      // The current run shows the degraded states: sampled ownership and run warnings.
      status: 'ready',
      ownershipMethod: 'sampled',
      ownershipCoverage: 0.64,
      warnings: [
        {
          code: 'ownership_sampled',
          message: 'Ownership estimated from 64% of lines',
          data: { coverage: 0.64 },
        },
        { code: 'summaries_capped', message: 'Summaries capped for this run' },
      ],
    },
  ];
  for (const spec of specs) {
    await insertRun(db, spec);
    await insertRunTables(db, {
      spec,
      personIds,
      activity: activity.filter((row) => row.week < spec.weeks),
      prs: prs.filter((pr) => pr.week < spec.weeks),
      reviews: reviews.filter((review) => review.week < spec.weeks),
      ownership,
    });
  }

  const current = specs[1];
  await db
    .update(repos)
    .set({ currentRunId: DEMO_CURRENT_RUN_ID, lastAnalyzedSha: current?.headSha })
    .where(eq(repos.id, DEMO_REPO_ID));
  await insertPullRequests(db, personIds, prs, reviews);
  await insertReviews(db, personIds, reviews);
  await insertSummaries(db, prs);
  await insertIssues(db, prs);
  // Two more repositories (one private) in which some of the same people work: the profile pages.
  await seedDemoProfiles(db, personIds);

  return {
    repoId: DEMO_REPO_ID,
    previousRunId: DEMO_PREVIOUS_RUN_ID,
    currentRunId: DEMO_CURRENT_RUN_ID,
    personIds,
  };
}

/** Humans who merge: apart from the self-merged PRs below, never the author or co-author of the PR they merge. */
const MERGERS = [1, 2, 0, 3];

/** Every thirteenth PR of a human (from the fourth) is merged by its own author. */
const isSelfMerged = (pr: DemoPr) => pr.number % 13 === 4 && ROSTER[pr.author]?.kind === 'user';

function mergerOf(pr: DemoPr): number {
  if (isSelfMerged(pr)) return pr.author;
  const start = pr.number % MERGERS.length;
  for (let step = 0; step < MERGERS.length; step += 1) {
    const candidate = MERGERS[(start + step) % MERGERS.length] ?? 0;
    if (candidate !== pr.author && candidate !== pr.coauthor) return candidate;
  }
  return 1;
}

async function insertPullRequests(
  db: Db,
  personIds: number[],
  prs: readonly DemoPr[],
  reviews: readonly DemoReview[],
) {
  const responders = firstResponders(reviews);
  await db.insert(pullRequests).values([
    ...prs.map((pr) => {
      const first = responders.get(pr.number);
      return buildPullRequest({
        repoId: DEMO_REPO_ID,
        number: pr.number,
        ghId: 5_000_000_000 + pr.number,
        nodeId: `PR_demo_${pr.number}`,
        title: pr.title,
        // Only ever read as model input; the page never shows it (a test looks for this marker).
        bodyExcerpt: `BODY_SENTINEL for ${pr.title}`,
        state: 'merged',
        authorPersonId: personIds[pr.author] ?? null,
        mergedByPersonId: pid(personIds, mergerOf(pr)),
        createdAt: new Date(pr.mergedAt.getTime() - 2 * DAY_MS),
        updatedAtGh: pr.mergedAt,
        mergedAt: pr.mergedAt,
        closedAt: pr.mergedAt,
        // Team labels: the kind is its own badge on the page, so it is not repeated as a label.
        labels: [`team:${pr.home}`],
        convType: pr.kind === 'other' ? null : pr.kind,
        additions: 40 + pr.number,
        deletions: 10,
        changedFiles: filesOf(pr).length,
        firstResponseAt: first?.at ?? null,
        firstResponderPersonId: first ? pid(personIds, first.member) : null,
      });
    }),
    ...UNMERGED_PRS.map((pr) =>
      buildPullRequest({
        repoId: DEMO_REPO_ID,
        number: pr.number,
        ghId: 5_000_000_000 + pr.number,
        nodeId: `PR_demo_${pr.number}`,
        title: pr.title,
        bodyExcerpt: `BODY_SENTINEL for ${pr.title}`,
        state: pr.state,
        isDraft: pr.state === 'open',
        authorPersonId: pid(personIds, 3),
        createdAt: new Date('2026-02-20T09:00:00Z'),
        updatedAtGh: new Date('2026-02-25T09:00:00Z'),
        mergedAt: null,
        closedAt: pr.state === 'closed' ? new Date('2026-02-25T09:00:00Z') : null,
        labels: ['wip'],
        additions: 120,
        deletions: 20,
        changedFiles: 4,
      }),
    ),
  ]);
  await insertPrFiles(db, prs);
  await insertPrCommits(db, personIds, prs);
}

async function insertPrFiles(db: Db, prs: readonly DemoPr[]) {
  const rows = prs.flatMap((pr) =>
    filesOf(pr).map((file) => buildPrFile({ repoId: DEMO_REPO_ID, prNumber: pr.number, ...file })),
  );
  for (let at = 0; at < rows.length; at += 1000) {
    await db.insert(prFiles).values(rows.slice(at, at + 1000));
  }
}

/** One to three commits per PR: the first carries the PR's title, the others say what changed. */
async function insertPrCommits(db: Db, personIds: number[], prs: readonly DemoPr[]) {
  const rows = prs.flatMap((pr) => {
    const authorId = personIds[pr.author];
    return Array.from({ length: 1 + (pr.number % 3) }, (_, index) =>
      buildPrCommit({
        repoId: DEMO_REPO_ID,
        prNumber: pr.number,
        sha: demoSha(`pr-${pr.number}-commit-${index}`),
        authorUserIds: authorId === undefined ? [] : [PERSON_ID_BASE + pr.author],
        messageHeadline: index === 0 ? pr.title : `address review comments (${index})`,
      }),
    );
  });
  for (let at = 0; at < rows.length; at += 1000) {
    await db.insert(prCommits).values(rows.slice(at, at + 1000));
  }
}

async function insertReviews(db: Db, personIds: number[], reviews: readonly DemoReview[]) {
  if (reviews.length === 0) return;
  await db.insert(prReviews).values(
    reviews.map((review) =>
      buildPrReview({
        repoId: DEMO_REPO_ID,
        prNumber: review.prNumber,
        reviewerPersonId: pid(personIds, review.member),
        state: review.approval ? 'approved' : 'commented',
        submittedAt: review.at,
        inlineCommentCount: review.approval ? 0 : 2,
        bodyLength: review.approval ? 0 : 80,
        isSubstantive: !review.approval,
      }),
    ),
  );
}

/** Issues that a PR mentions but that are still open: linked, never counted as closed. */
const OPEN_ISSUE_BASE = 2000;
const mentionsOpenIssue = (pr: DemoPr) => pr.number % 10 === 3 && !closesIssue(pr);

/**
 * One closed issue per issue-closing PR, linked to it and closed an hour after the merge, and an
 * open issue linked from some other PRs.
 */
async function insertIssues(db: Db, prs: readonly DemoPr[]) {
  const closing = prs.filter(closesIssue);
  const open = prs.filter(mentionsOpenIssue);
  if (closing.length === 0) return;
  if (open.length > 0) {
    await db.insert(issues).values(
      open.map((pr) =>
        buildIssue({
          repoId: DEMO_REPO_ID,
          number: OPEN_ISSUE_BASE + pr.number,
          ghId: 6_500_000_000 + pr.number,
          title: `Follow-up: ${pr.title.replace(/^\w+: /, '')}`,
          state: 'open',
          createdAt: new Date(pr.mergedAt.getTime() - 3 * DAY_MS),
          updatedAtGh: new Date(pr.mergedAt.getTime() - DAY_MS),
          commentCount: 2,
          reactionCount: 1,
          participantCount: 2,
        }),
      ),
    );
    await db.insert(prIssueLinks).values(
      open.map((pr) =>
        buildPrIssueLink({
          repoId: DEMO_REPO_ID,
          prNumber: pr.number,
          issueNumber: OPEN_ISSUE_BASE + pr.number,
        }),
      ),
    );
  }
  await db.insert(issues).values(
    closing.map((pr) =>
      buildIssue({
        repoId: DEMO_REPO_ID,
        number: ISSUE_BASE + pr.number,
        ghId: 6_000_000_000 + pr.number,
        title: `Request: ${pr.title.replace(/^\w+: /, '')}`,
        state: 'closed',
        stateReason: 'completed',
        createdAt: new Date(pr.mergedAt.getTime() - 5 * DAY_MS),
        closedAt: new Date(pr.mergedAt.getTime() + 3_600_000),
        updatedAtGh: new Date(pr.mergedAt.getTime() + 3_600_000),
        commentCount: pr.number % 5,
        reactionCount: pr.number % 3,
        participantCount: 1 + (pr.number % 3),
      }),
    ),
  );
  await db.insert(prIssueLinks).values(
    closing.map((pr) =>
      buildPrIssueLink({
        repoId: DEMO_REPO_ID,
        prNumber: pr.number,
        issueNumber: ISSUE_BASE + pr.number,
      }),
    ),
  );
}

/** One-line summaries for the newer half of the PRs; the rest stay without one. */
async function insertSummaries(db: Db, prs: readonly DemoPr[]) {
  const summarized = prs.filter((pr) => pr.number % 2 === 0);
  if (summarized.length === 0) return;
  await db.insert(prSummaries).values(
    summarized.map((pr) =>
      buildPrSummary({
        repoId: DEMO_REPO_ID,
        prNumber: pr.number,
        provider: 'seed',
        model: 'seed-fast',
        output: {
          one_line: `Adds ${pr.title.replace(/^\w+: /, '')} to the ${pr.home} area.`,
          kind: pr.kind,
          areas: [pr.home],
        },
      }),
    ),
  );
}

interface RunData {
  spec: RunSpec;
  personIds: number[];
  activity: Activity[];
  prs: DemoPr[];
  reviews: DemoReview[];
  ownership: AreaOwnership;
}

function pid(personIds: readonly number[], member: number): number {
  const id = personIds[member];
  if (id === undefined) throw new Error(`seed: no person at ${member}`);
  return id;
}

async function insertRunTables(db: Db, data: RunData): Promise<void> {
  const { spec, personIds, activity, prs, reviews: reviewRows, ownership } = data;
  const runId = spec.runId;
  const credited = (pr: DemoPr, member: number) => pr.author === member || pr.coauthor === member;

  // Weekly rows per person; merged PRs are credited to the author and the co-author.
  const responders = firstResponders(reviewRows);
  const issuesOf = (row: Activity) =>
    prs.filter((pr) => closesIssue(pr) && credited(pr, row.member) && pr.week === row.week);
  const weekly = activity.map((row) => {
    const mergedPrs = prs.filter((pr) => credited(pr, row.member) && pr.week === row.week);
    const byKind = (kind: PrKind) => mergedPrs.filter((pr) => pr.kind === kind).length;
    const closed = issuesOf(row);
    return buildRunPersonWeekly({
      runId,
      personId: pid(personIds, row.member),
      week: weekKey(row.week),
      commits: row.commits,
      linesAddedEffective: row.added,
      linesDeletedEffective: row.deleted,
      survivingLines: Math.round(row.added * 0.5),
      linesAddedOwnership: Math.round(row.added * 0.9),
      churnLines: Math.round(row.added * 0.05),
      prsOpened: mergedPrs.filter((pr) => pr.author === row.member).length,
      prsMerged: mergedPrs.length,
      prsMergedFeat: byKind('feat'),
      prsMergedFix: byKind('fix'),
      prsMergedRefactor: byKind('refactor'),
      prsMergedPerf: byKind('perf'),
      prsMergedTest: byKind('test'),
      prsMergedDocs: byKind('docs'),
      prsMergedChore: byKind('chore'),
      prsMergedOther: byKind('other'),
      reviewsSubstantive: row.reviews,
      reviewsApprovalOnly: row.approvals,
      firstResponses: [...responders.values()].filter(
        (review) => review.member === row.member && review.week === row.week,
      ).length,
      issuesClosed: closed.length,
      issuesClosedWeighted: sum(closed.map(issueWeight)),
    });
  });
  if (weekly.length > 0) await db.insert(runPersonWeekly).values(weekly);

  // Per-person totals.
  const survivingByMember = new Map<number, number>();
  for (const owner of [...ownership.web, ...ownership.core]) {
    survivingByMember.set(owner.member, (survivingByMember.get(owner.member) ?? 0) + owner.lines);
  }
  const totalSurviving = sum([...survivingByMember.values()]);
  // METRICS 7.1: shares are of all source and test lines at HEAD, attributed or not.
  const ownershipLinesTotal = AREA_LINES.web + AREA_LINES.core + AREA_LINES.legacy;
  const asOf = spec.finishedAt;
  const knowledge = moduleKnowledge(ownership, new Set(activity.map((row) => row.member)));
  const memberRows = ROSTER.flatMap((member, index) => {
    const rows = activity.filter((row) => row.member === index);
    if (rows.length === 0) return [];
    const added = sum(rows.map((row) => row.added));
    const mine = prs.filter((pr) => credited(pr, index));
    const byKind: Record<string, number> = {};
    for (const pr of mine) byKind[pr.kind] = (byKind[pr.kind] ?? 0) + 1;
    const weeks = rows.map((row) => row.week);
    const first = weekDate(Math.min(...weeks));
    const last = weekDate(Math.max(...weeks));
    const surviving = survivingByMember.get(index) ?? 0;
    const reviews = sum(rows.map((row) => row.reviews));
    const approvals = sum(rows.map((row) => row.approvals));
    const reverted = mine.filter(isReverted).length;
    return [
      {
        index,
        member,
        added,
        commits: sum(rows.map((row) => row.commits)),
        surviving,
        prs: mine.length,
        first,
        last,
        stats: buildRunPersonStats({
          runId,
          personId: pid(personIds, index),
          isBot: member.kind === 'bot',
          commits: sum(rows.map((row) => row.commits)),
          linesAddedEffective: added,
          linesDeletedEffective: sum(rows.map((row) => row.deleted)),
          linesAddedRaw: Math.round(added * 1.15),
          linesDeletedRaw: Math.round(sum(rows.map((row) => row.deleted)) * 1.15),
          linesByClass: { source: Math.round(added * 0.7), test: Math.round(added * 0.3) },
          linesAddedOwnership: Math.round(added * 0.9),
          survivingLines: surviving,
          survivalRate: added > 0 ? Math.min(1, surviving / (added * 0.9)) : null,
          survivingShare: surviving / ownershipLinesTotal,
          churnLinesSelf: Math.round(added * 0.03),
          churnLinesOthers: Math.round(added * 0.02),
          churnRate: 0.05,
          filesTouched: 3 + rows.length,
          modulesTouched: member.home === 'docs' ? 1 : 2,
          commitsReverted: reverted,
          modulesTopOwner: knowledge.topOwned.get(index) ?? 0,
          modulesSoleKnowledge: knowledge.sole.get(index) ?? 0,
          issuesClosed: sum(rows.map((row) => issuesOf(row).length)),
          issuesClosedWeighted: sum(rows.flatMap((row) => issuesOf(row).map(issueWeight))),
          prsOpened: mine.filter((pr) => pr.author === index).length,
          prsMerged: mine.length,
          prsByKind: byKind,
          prMedianHoursToMerge: mine.length > 0 ? 18 + index : null,
          reviewsSubstantive: reviews,
          reviewsApprovalOnly: approvals,
          reviewsTotal: reviews + approvals,
          prsReviewed: reviews + approvals,
          authorsReviewed: new Set(
            reviewRows
              .filter((review) => review.member === index && !review.approval)
              .map((review) => prs.find((pr) => pr.number === review.prNumber)?.author),
          ).size,
          firstResponses: [...responders.values()].filter((review) => review.member === index)
            .length,
          medianFirstResponseHours: reviews > 0 ? 6 : null,
          firstContributionAt: first,
          lastContributionAt: last,
          tenureDays: Math.round((last.getTime() - first.getTime()) / DAY_MS),
          activeWeeks: rows.length,
          activeWeekRatio: rows.length / spec.weeks,
        }),
      },
    ];
  });
  await db.insert(runPersonStats).values(memberRows.map((row) => row.stats));

  // PRs and credits.
  if (prs.length > 0) {
    await db.insert(runPrs).values([
      ...prs.map((pr) => {
        const summary = summarizeFiles(filesOf(pr));
        return buildRunPr({
          runId,
          prNumber: pr.number,
          kind: pr.kind,
          kindSource: pr.kind === 'other' ? 'none' : 'conventional_title',
          primaryAreaId: summary.primaryAreaId,
          moduleAreaIds: summary.moduleAreaIds,
          linesEffective: summary.linesEffective,
          isReverted: isReverted(pr),
        });
      }),
      // An open and a closed-unmerged PR: in the run, but never credited.
      ...UNMERGED_PRS.filter(() => spec.weeks === TOTAL_WEEKS).map((pr) =>
        buildRunPr({
          runId,
          prNumber: pr.number,
          kind: 'other',
          kindSource: 'none',
          primaryAreaId: null,
          moduleAreaIds: [],
          linesEffective: 0,
        }),
      ),
    ]);
    await db.insert(runPrCredits).values(
      prs.flatMap((pr) => [
        buildRunPrCredit({
          runId,
          prNumber: pr.number,
          personId: pid(personIds, pr.author),
          role: 'author',
        }),
        ...(pr.coauthor === null
          ? []
          : [
              buildRunPrCredit({
                runId,
                prNumber: pr.number,
                personId: pid(personIds, pr.coauthor),
                role: 'coauthor',
              }),
            ]),
      ]),
    );
  }

  await insertRepoWeekly(db, runId, activity, prs);
  await insertAreas(db, { ...data, memberRows, asOf });
  await insertFiles(db, runId);
  await insertWeeklyByArea(db, runId, personIds, activity);
  await insertClusters(db, runId, personIds, prs);
  await insertNarratives(db, runId, personIds, prs);

  const humans = memberRows.filter((row) => row.member.kind !== 'bot');
  // A PR counts when at least one credited person is not a bot (DATA_MODEL 7).
  const humanPrs = prs.filter((pr) => ROSTER[pr.author]?.kind !== 'bot' || pr.coauthor !== null);
  await db.insert(runRepoStats).values(
    buildRunRepoStats({
      runId,
      contributors: humans.length,
      botsExcluded: memberRows.length - humans.length,
      unlinkedPeople: humans.filter((row) => row.member.kind === 'unlinked').length,
      commits: sum(humans.map((row) => row.commits)),
      linesAddedEffective: sum(memberRows.map((row) => row.added)),
      linesDeletedEffective: sum(activity.map((row) => row.deleted)),
      linesExcluded: { generated: 1200, vendored: 400, lockfile: 3000 },
      linesByClass: { source: 2100, test: 900, docs: 200, config: 100 },
      ownershipLinesTotal,
      survivingLinesAttributed: totalSurviving,
      prsMerged: humanPrs.length,
      prsByKind: countKinds(humanPrs),
      reviewsSubstantive: sum(activity.map((row) => row.reviews)),
      issuesClosed: prs.filter(closesIssue).length,
      firstCommitAt: weekDate(0),
      lastCommitAt: weekDate(spec.weeks - 1),
      modulesCount: 5,
      modulesAtRisk: 2,
      headFilesByClass: HEAD_FILES_BY_CLASS,
    }),
  );
}

/**
 * The repository-level weekly series (non-bot only): commits and lines of human rows, merged PRs
 * with at least one human credit counted once, reviews of humans, and the humans active that week.
 */
async function insertRepoWeekly(
  db: Db,
  runId: string,
  activity: readonly Activity[],
  prs: readonly DemoPr[],
): Promise<void> {
  const isHuman = (member: number) => ROSTER[member]?.kind !== 'bot';
  const weeks = [...new Set(activity.map((row) => row.week))].sort((a, b) => a - b);
  const rows = weeks.map((week) => {
    const humans = activity.filter((row) => row.week === week && isHuman(row.member));
    return {
      runId,
      week: weekKey(week),
      commits: sum(humans.map((row) => row.commits)),
      prsMerged: prs.filter(
        (pr) => pr.week === week && (isHuman(pr.author) || pr.coauthor !== null),
      ).length,
      linesAddedEffective: sum(humans.map((row) => row.added)),
      linesDeletedEffective: sum(humans.map((row) => row.deleted)),
      issuesClosed: prs.filter((pr) => pr.week === week && closesIssue(pr)).length,
      reviewsSubstantive: sum(humans.map((row) => row.reviews)),
      contributors: humans.length,
    };
  });
  if (rows.length > 0) await db.insert(runRepoWeekly).values(rows);
}

function countKinds(prs: readonly DemoPr[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const pr of prs) counts[pr.kind] = (counts[pr.kind] ?? 0) + 1;
  return counts;
}

interface MemberRow {
  index: number;
  member: Member;
  added: number;
  commits: number;
  surviving: number;
  prs: number;
  first: Date;
  last: Date;
}

/** Areas: root, apps, apps/web (module), apps/web/src, packages, packages/core (module), ... */
async function insertAreas(
  db: Db,
  data: RunData & { memberRows: readonly MemberRow[]; asOf: Date },
): Promise<void> {
  const { spec, personIds, ownership, memberRows, asOf } = data;
  const runId = spec.runId;
  const byMember = new Map(memberRows.map((row) => [row.index, row]));

  const moduleOwners = (owners: readonly OwnerRow[]) =>
    owners
      .filter((owner) => byMember.has(owner.member))
      .sort((a, b) => b.lines - a.lines || a.member - b.member);
  const web = moduleOwners(ownership.web);
  // The web module's own files and the module nested in it: the web subtree, split.
  const { own: webOwn, nested: widgetOwners } = splitWeb(web);
  const core = moduleOwners(ownership.core);
  const botLines = byMember.has(BOT_OWNER.member) ? BOT_OWNER.lines : 0;
  const root = moduleOwners(
    ROSTER.map((_, member) => ({
      member,
      lines:
        (ownership.web.find((o) => o.member === member)?.lines ?? 0) +
        (ownership.core.find((o) => o.member === member)?.lines ?? 0),
    })).filter((o) => o.lines > 0),
  );

  const lastActive = (member: number) => byMember.get(member)?.last ?? null;
  const moduleStats = (owners: OwnerRow[], lines: number) => {
    const ranked = owners.map((owner) => ({
      personId: pid(personIds, owner.member),
      lines: owner.lines,
    }));
    const factor = busFactor(ranked);
    const top = owners[0];
    const total = sum(owners.map((o) => o.lines));
    return {
      busFactor: factor,
      topOwnerPersonId: top ? pid(personIds, top.member) : null,
      topOwnerShare: top && total > 0 ? top.lines / total : null,
      topOwnerLastActiveAt: top ? lastActive(top.member) : null,
      risk: riskFor(
        {
          busFactor: factor,
          ownershipLines: lines,
          topOwnersLastActiveAt: owners
            .slice(0, factor ?? 0)
            .map((owner) => lastActive(owner.member)?.getTime() ?? null),
        },
        asOf,
      ),
    };
  };

  const area = (
    id: number,
    path: string,
    depth: number,
    parentId: number | null,
    over: Partial<typeof runAreas.$inferInsert>,
  ) =>
    buildRunArea({
      runId,
      id,
      path,
      depth,
      parentId,
      name: path === '' ? DEMO_NAME : (path.split('/').at(-1) ?? path),
      isModule: false,
      moduleKind: null,
      ownershipCoverage: spec.ownershipCoverage,
      ...over,
      // An area without source or test lines has nothing to blame: its coverage is 1 (DATA_MODEL 7).
      ...(over.ownershipLines === 0 ? { ownershipCoverage: 1 } : {}),
    });

  const commitsOf = (home: Home | 'all') =>
    sum(
      memberRows
        .filter((row) => home === 'all' || row.member.home === home)
        .map((row) => row.commits),
    );
  const legacyOwners = [
    { member: LEGACY_OWNER, lines: 258 },
    { member: LEGACY_OWNER + 3, lines: 42 },
  ].filter((owner) => byMember.has(owner.member));
  const rows = [
    area(0, '', 0, null, {
      isModule: true,
      moduleKind: 'root',
      manifest: 'package.json',
      fileCount: ROOT_FILE_COUNT,
      filesByClass: HEAD_FILES_BY_CLASS,
      ownershipLines: AREA_LINES.web + AREA_LINES.core + AREA_LINES.legacy,
      moduleOwnershipLines: 0,
      survivingAttributedLines: sum(root.map((o) => o.lines)) + botLines,
      contributors: memberRows.filter((row) => row.member.kind !== 'bot').length,
      commits: commitsOf('all'),
      linesAddedEffective: sum(memberRows.map((row) => row.added)),
      linesDeletedEffective: Math.round(sum(memberRows.map((row) => row.added)) * 0.4),
      firstActivityAt: weekDate(0),
      lastActivityAt: weekDate(spec.weeks - 1),
      ...moduleStats(root, 0),
      // The root module owns no source files of its own, so its risk is never evaluated.
      risk: 'none',
    }),
    area(1, 'apps', 1, 0, { ...areaFacts('web', web, spec.weeks, commitsOf('web')), fileCount: 5 }),
    area(2, 'apps/web', 2, 1, {
      ...areaFacts('web', web, spec.weeks, commitsOf('web')),
      fileCount: 5,
      filesByClass: { source: 2, test: 1, config: 2 },
      isModule: true,
      moduleKind: 'manifest',
      manifest: 'package.json',
      // The module's own files: the module nested in it (below) is not part of them.
      moduleOwnershipLines: WEB_OWN_LINES,
      ...moduleStats(webOwn, WEB_OWN_LINES),
    }),
    area(6, 'apps/web/src', 3, 2, {
      ...areaFacts('web', webOwn, spec.weeks, commitsOf('web')),
      fileCount: 2,
      filesByClass: { source: 1, test: 1 },
      ownershipLines: WEB_OWN_LINES,
      linesAddedEffective: WEB_OWN_LINES * 1.4,
      linesDeletedEffective: WEB_OWN_LINES * 0.5,
    }),
    // A module inside the web module: its lines count in the web subtree, not in the web module.
    area(WIDGETS_AREA_ID, 'apps/web/widgets', 3, 2, {
      ...areaFacts('web', widgetOwners, spec.weeks, Math.round(commitsOf('web') / 6)),
      fileCount: 2,
      filesByClass: { source: 1, config: 1 },
      ownershipLines: WIDGETS_LINES,
      linesAddedEffective: WIDGETS_LINES * 1.4,
      linesDeletedEffective: WIDGETS_LINES * 0.5,
      isModule: true,
      moduleKind: 'manifest',
      manifest: 'package.json',
      moduleOwnershipLines: WIDGETS_LINES,
      ...moduleStats(widgetOwners, WIDGETS_LINES),
    }),
    area(3, 'packages', 1, 0, areaFacts('core', core, spec.weeks, commitsOf('core'), botLines)),
    area(4, 'packages/core', 2, 3, {
      ...areaFacts('core', core, spec.weeks, commitsOf('core'), botLines),
      isModule: true,
      moduleKind: 'manifest',
      manifest: 'package.json',
      moduleOwnershipLines: AREA_LINES.core,
      ...moduleStats(core, AREA_LINES.core),
    }),
    area(
      7,
      'packages/core/src',
      3,
      4,
      areaFacts('core', core, spec.weeks, commitsOf('core'), botLines),
    ),
    // A module nobody has touched for months, owned by one person: the orphaned-risk example.
    area(8, 'packages/legacy', 2, 3, {
      isModule: true,
      moduleKind: 'manifest',
      manifest: 'package.json',
      fileCount: 3,
      filesByClass: { source: 2, config: 1 },
      ownershipLines: AREA_LINES.legacy,
      moduleOwnershipLines: AREA_LINES.legacy,
      survivingAttributedLines: legacyOwners.reduce((total, owner) => total + owner.lines, 0),
      contributors: legacyOwners.length,
      commits: 9,
      linesAddedEffective: 420,
      linesDeletedEffective: 80,
      firstActivityAt: weekDate(4),
      lastActivityAt: new Date(asOf.getTime() - 200 * DAY_MS),
      busFactor: 1,
      topOwnerPersonId: pid(personIds, LEGACY_OWNER),
      topOwnerShare: 0.86,
      topOwnerLastActiveAt: new Date(asOf.getTime() - 200 * DAY_MS),
      risk: 'orphaned',
    }),
    area(5, 'docs', 1, 0, {
      fileCount: 1 + SPECIAL_FILES.length,
      filesByClass: { docs: 1 + SPECIAL_FILES.length },
      ownershipLines: 0,
      survivingAttributedLines: 0,
      contributors: memberRows.filter((row) => row.member.home === 'docs').length,
      commits: commitsOf('docs'),
      linesAddedEffective: 120,
      linesDeletedEffective: 20,
      firstActivityAt: weekDate(6),
      lastActivityAt: weekDate(spec.weeks - 2),
    }),
    // Plain directories with awkward names, each holding one docs page.
    ...DEMO_SPECIAL_DIRS.map((path, index) =>
      area(SPECIAL_AREA_BASE + index, path, 2, 5, {
        fileCount: 1,
        filesByClass: { docs: 1 },
        ownershipLines: 0,
        survivingAttributedLines: 0,
        contributors: 1,
        commits: 2 + index,
        linesAddedEffective: 30 + index * 5,
        linesDeletedEffective: 4,
        firstActivityAt: weekDate(8 + index),
        lastActivityAt: weekDate(spec.weeks - 3),
      }),
    ),
  ];
  await db.insert(runAreas).values(rows);

  // Sparse per-area ownership rows: every owner of each module, repeated on its ancestors. The
  // share's denominator is all of the area's source and test lines, attributed or not.
  const perArea = (
    key: 'web' | 'core',
    areaIds: readonly number[],
    owners: readonly OwnerRow[],
    total: number,
  ) =>
    areaIds.flatMap((areaId) =>
      owners.map((owner) => {
        const row = byMember.get(owner.member);
        const fraction = AFFINITY[row?.member.home ?? 'docs'][key];
        return buildRunAreaPersonStats({
          runId,
          areaId,
          personId: pid(personIds, owner.member),
          survivingLines: owner.lines,
          survivingShare: total > 0 ? owner.lines / total : 0,
          linesAddedEffective: Math.round((row?.added ?? 0) * fraction),
          linesDeletedEffective: Math.round((row?.added ?? 0) * fraction * 0.4),
          commits: Math.max(1, Math.round((row?.commits ?? 0) * fraction)),
          prsMerged: Math.round((row?.prs ?? 0) * fraction),
          firstAt: row?.first ?? weekDate(0),
          lastAt: row?.last ?? weekDate(0),
        });
      }),
    );
  const rootRows = root.map((owner) => {
    const row = byMember.get(owner.member);
    return buildRunAreaPersonStats({
      runId,
      areaId: 0,
      personId: pid(personIds, owner.member),
      survivingLines: owner.lines,
      survivingShare: owner.lines / (AREA_LINES.web + AREA_LINES.core + AREA_LINES.legacy),
      linesAddedEffective: row?.added ?? 0,
      linesDeletedEffective: Math.round((row?.added ?? 0) * 0.4),
      commits: row?.commits ?? 0,
      prsMerged: row?.prs ?? 0,
      firstAt: row?.first ?? weekDate(0),
      lastAt: row?.last ?? weekDate(0),
    });
  });
  const botRootRows =
    botLines > 0
      ? [
          buildRunAreaPersonStats({
            runId,
            areaId: 0,
            personId: pid(personIds, BOT_OWNER.member),
            survivingLines: BOT_OWNER.lines,
            survivingShare:
              BOT_OWNER.lines / (AREA_LINES.web + AREA_LINES.core + AREA_LINES.legacy),
            linesAddedEffective: byMember.get(BOT_OWNER.member)?.added ?? 0,
            linesDeletedEffective: 0,
            commits: byMember.get(BOT_OWNER.member)?.commits ?? 0,
            prsMerged: byMember.get(BOT_OWNER.member)?.prs ?? 0,
            firstAt: byMember.get(BOT_OWNER.member)?.first ?? weekDate(0),
            lastAt: byMember.get(BOT_OWNER.member)?.last ?? weekDate(0),
          }),
        ]
      : [];
  const legacyRows = legacyOwners.map((owner) => {
    const row = byMember.get(owner.member);
    return buildRunAreaPersonStats({
      runId,
      areaId: 8,
      personId: pid(personIds, owner.member),
      survivingLines: owner.lines,
      survivingShare: owner.lines / AREA_LINES.legacy,
      linesAddedEffective: 200,
      linesDeletedEffective: 40,
      commits: 4,
      prsMerged: 1,
      firstAt: row?.first ?? weekDate(0),
      lastAt: new Date(asOf.getTime() - 200 * DAY_MS),
    });
  });
  await db.insert(runAreaPersonStats).values([
    ...rootRows,
    ...botRootRows,
    // The web subtree (`apps`, `apps/web`), then the plain directory and the nested module.
    ...perArea('web', [1, 2], web, AREA_LINES.web),
    ...perArea('web', [6], webOwn, WEB_OWN_LINES),
    ...perArea('web', [WIDGETS_AREA_ID], widgetOwners, WIDGETS_LINES),
    ...perArea('core', [3, 4, 7], core, AREA_LINES.core),
    ...(botLines > 0 ? perArea('core', [3, 4, 7], [BOT_OWNER], AREA_LINES.core) : []),
    ...legacyRows,
  ]);
}

function areaFacts(
  key: 'web' | 'core',
  owners: readonly OwnerRow[],
  weeks: number,
  commits: number,
  /** Lines held by bots: attributed, but not people and never owners. */
  botLines = 0,
): Partial<typeof runAreas.$inferInsert> {
  const lines = AREA_LINES[key];
  return {
    fileCount: 4,
    filesByClass: { source: 1, test: 1, config: 1 },
    ownershipLines: lines,
    survivingAttributedLines: sum(owners.map((owner) => owner.lines)) + botLines,
    contributors: owners.length,
    commits,
    linesAddedEffective: lines * 1.4,
    linesDeletedEffective: lines * 0.5,
    firstActivityAt: weekDate(0),
    lastActivityAt: weekDate(weeks - 1),
  };
}

async function insertFiles(db: Db, runId: string): Promise<void> {
  const files: [string, string, number, number, number, number][] = [
    ['package.json', 'config', 40, 0, 0, 1],
    ['README.md', 'docs', 80, 0, 0, 2],
    ['docs/guide.md', 'docs', 120, 5, 0, 3],
    ['apps/web/package.json', 'config', 30, 2, 2, 4],
    ['apps/web/src/app.ts', 'source', 700, 6, 2, 5],
    ['apps/web/src/app.test.ts', 'test', 300, 6, 2, 6],
    ['apps/web/widgets/package.json', 'config', 24, 9, 9, 10],
    ['apps/web/widgets/widget.ts', 'source', 200, 9, 9, 11],
    ...SPECIAL_FILES.map((path, index): [string, string, number, number, number, number] => [
      path,
      'docs',
      40,
      SPECIAL_AREA_BASE + index,
      0,
      20 + index,
    ]),
    ['packages/core/package.json', 'config', 30, 4, 4, 7],
    ['packages/core/src/index.ts', 'source', 1400, 7, 4, 8],
    ['packages/core/src/index.test.ts', 'test', 600, 7, 4, 9],
  ];
  await db.insert(runFiles).values(
    files.map(([path, fileClass, lineCount, areaId, moduleAreaId, seed]) =>
      buildRunFile({
        runId,
        path,
        blobSha: fakeSha(0xf11e00 + seed),
        fileClass: fileClass as 'source',
        lineCount,
        byteSize: lineCount * 32,
        areaId,
        moduleAreaId,
      }),
    ),
  );
}

async function insertWeeklyByArea(
  db: Db,
  runId: string,
  personIds: readonly number[],
  activity: readonly Activity[],
): Promise<void> {
  const rows = activity.flatMap((row) => {
    const member = ROSTER[row.member];
    if (!member) return [];
    const mine = (areaId: number, fraction: number) =>
      buildRunAreaPersonWeekly({
        runId,
        areaId,
        personId: pid(personIds, row.member),
        week: weekKey(row.week),
        commits: Math.round(row.commits * fraction),
        prsMerged: Math.round(row.prKinds.length * fraction),
        linesAddedEffective: Math.round(row.added * fraction),
        linesDeletedEffective: Math.round(row.deleted * fraction),
      });
    const affinity = AFFINITY[member.home];
    return [
      mine(0, 1),
      mine(1, affinity.web),
      mine(2, affinity.web),
      mine(3, affinity.core),
      mine(4, affinity.core),
      mine(5, affinity.docs),
      mine(WIDGETS_AREA_ID, affinity.web * 0.15),
      // The awkwardly named directories have weekly rows, except the last (the escaped path),
      // whose page shows its module's series instead.
      ...DEMO_SPECIAL_DIRS.slice(0, -1).map((_, index) =>
        mine(SPECIAL_AREA_BASE + index, affinity.docs * 0.2),
      ),
    ].filter((r) => (r.commits ?? 0) > 0 || (r.linesAddedEffective ?? 0) > 0);
  });
  if (rows.length > 0) await db.insert(runAreaPersonWeekly).values(rows);
}

async function insertClusters(
  db: Db,
  runId: string,
  personIds: readonly number[],
  prs: readonly DemoPr[],
): Promise<void> {
  const feats = prs.filter((pr) => pr.kind === 'feat');
  const group = (home: Home) => feats.filter((pr) => pr.home === home);
  const cluster = (
    id: number,
    name: string,
    areaId: number,
    list: readonly DemoPr[],
    member: number | null,
  ) => {
    const times = list.map((pr) => pr.mergedAt.getTime());
    return buildRunFeatureCluster({
      runId,
      id,
      personId: member === null ? null : pid(personIds, member),
      areaId,
      key: `${areaId}:${name.toLowerCase().replaceAll(' ', '-')}`,
      name,
      // The pooled "Other work" bucket is named by rule; the feature clusters by the model.
      nameSource: name.startsWith('Other work') ? 'fallback' : 'llm',
      prNumbers: list.map((pr) => pr.number),
      kindCounts: countKinds(list),
      firstMergedAt: new Date(Math.min(...times)),
      lastMergedAt: new Date(Math.max(...times)),
    });
  };
  const HOME_AREA: Record<Home, { id: number; label: string; path: string }> = {
    web: { id: 2, label: 'Web app', path: 'apps/web' },
    core: { id: 4, label: 'Core library', path: 'packages/core' },
    docs: { id: 5, label: 'Documentation', path: 'docs' },
  };
  // Repo-level clusters, then one set per person: their features in their home area (two or more
  // PRs make a cluster) and a pooled "Other work" bucket for the rest (METRICS 8.5).
  const candidates = [
    cluster(1, 'Web app features', 2, group('web'), null),
    cluster(2, 'Core library features', 4, group('core'), null),
  ];
  let nextId = 3;
  ROSTER.forEach((member, index) => {
    if (member.kind === 'bot') return;
    const home = HOME_AREA[member.home];
    const mine = prs.filter((pr) => pr.author === index || pr.coauthor === index);
    const features = mine.filter((pr) => pr.kind === 'feat');
    const others = mine.filter((pr) => pr.kind !== 'feat');
    if (features.length >= 2) {
      candidates.push(cluster(nextId, `${home.label} features`, home.id, features, index));
      nextId += 1;
    }
    if (others.length > 0) {
      candidates.push(cluster(nextId, `Other work in ${home.path}`, home.id, others, index));
      nextId += 1;
    }
  });
  const rows = candidates.filter((row) => (row.prNumbers?.length ?? 0) > 0);
  if (rows.length > 0) await db.insert(runFeatureClusters).values(rows);
}

async function insertNarratives(
  db: Db,
  runId: string,
  personIds: readonly number[],
  prs: readonly DemoPr[],
): Promise<void> {
  const rows = [0, 1, 2].flatMap((member) => {
    const mine = prs.filter((pr) => pr.author === member).slice(0, 3);
    if (mine.length === 0) return [];
    const name = ROSTER[member]?.name ?? 'This contributor';
    return [
      buildRunPersonNarrative({
        runId,
        personId: pid(personIds, member),
        llmCacheKey: `seed-narrative-${member}`,
        promptVersion: 'person-narrative@1',
        provider: 'seed',
        model: 'seed-smart',
        narrative: {
          headline: {
            text: `${name} shipped most of the features in their home area.`,
            prs: mine.slice(0, 1).map((pr) => pr.number),
          },
          themes: [
            {
              title: 'Feature delivery',
              description: 'Merged pull requests that added user-facing capabilities.',
              prs: mine.map((pr) => pr.number),
            },
          ],
          notable: [
            {
              claim: 'Delivered the first version of a feature that others then built on.',
              prs: mine.slice(0, 1).map((pr) => pr.number),
            },
          ],
        },
        claimsTotal: 2,
        claimsDropped: 0,
        generatedAt: new Date('2026-03-02T11:50:00Z'),
      }),
    ];
  });
  if (rows.length > 0) await db.insert(runPersonNarratives).values(rows);
}
