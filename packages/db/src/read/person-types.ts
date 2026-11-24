import type { RunInfo } from './run-info';

// DTOs of the person profile (UI 4.5). Plain data only; the page turns them into cards, tables and
// chart inputs. Figures that follow the date range say so; HEAD snapshots and all-time figures are
// marked `snapshot` / `allTime` in the names so a page cannot mix them up silently.

export const PERSON_TABS = ['overview', 'prs', 'reviews', 'areas'] as const;
export type PersonTab = (typeof PERSON_TABS)[number];

/** Measures of the overview activity chart. */
export const PERSON_METRICS = ['prs', 'commits', 'reviews'] as const;
export type PersonMetric = (typeof PERSON_METRICS)[number];

export const PERSON_PRS_SORTS = ['merged', 'number', 'kind', 'lines'] as const;
export const PERSON_REVIEWS_SORTS = ['date', 'number', 'author'] as const;
export const PERSON_AREAS_SORTS = ['surviving', 'share', 'lines', 'last', 'area'] as const;

export type PersonPrsSort = (typeof PERSON_PRS_SORTS)[number];
export type PersonReviewsSort = (typeof PERSON_REVIEWS_SORTS)[number];
export type PersonAreasSort = (typeof PERSON_AREAS_SORTS)[number];

/** Rows a tab returns at most; `total` says how many matched, so the page can say it was cut off. */
export const PERSON_TAB_LIMIT = 300;

/** The person a profile page is for, as the URL identifies them. */
export interface PersonRef {
  personId: number;
  /** URL slug: the GitHub login, or `~<personId>` when the person has no login. */
  identity: string;
  login: string | null;
  displayName: string;
  avatarUrl: string | null;
  kind: 'user' | 'bot' | 'unlinked';
  isBot: boolean;
}

/** The weeks a `range` covers (inclusive week Mondays) and the param that named them. */
export interface PersonRange {
  param: string;
  fromWeek: string;
  toWeek: string;
}

/** Facts of the six impact dimensions plus the volume figures; see METRICS 7. */
export interface PersonFacts {
  // Volume context (additive).
  commits: number;
  linesAdded: number;
  linesDeleted: number;
  /** All time: files are not bucketed by week. */
  filesTouched: number;
  // Footprint and knowledge concentration (HEAD snapshots).
  survivingShare: number;
  modulesTopOwner: number;
  modulesSoleKnowledge: number;
  // Delivery.
  prsMerged: number;
  prsOpened: number;
  /** Merged PRs by kind, only kinds with at least one PR, most first. */
  prsByKind: { kind: string; count: number }[];
  issuesClosed: number;
  issuesClosedWeighted: number;
  /** All time. */
  medianHoursToMerge: number | null;
  // Collaboration.
  reviewsSubstantive: number;
  reviewsApprovalOnly: number;
  authorsReviewed: number;
  firstResponses: number;
  // Durability.
  /** Null when fewer than 50 ownership-class lines were written. */
  survivalRate: number | null;
  /** Lines written (in the range) that are still alive at HEAD. */
  survivingLines: number;
  /** All time. */
  churnRate: number | null;
  churnLinesSelf: number;
  churnLinesOthers: number;
  /** All time. */
  commitsReverted: number;
  // Sustainability.
  activeWeeks: number;
  /** All time. */
  activeWeekRatio: number;
  tenureDays: number;
  firstContributionAt: Date;
  lastContributionAt: Date;
}

export interface AreaEvidence {
  path: string;
  name: string;
  /** This person's surviving lines in the area's subtree. */
  survivingLines: number;
  /** Their share of the area's attributed lines, in [0, 1]. */
  share: number;
}

export interface SoleKnowledgeEvidence {
  path: string;
  name: string;
  /** Source and test lines of the module's own files. */
  ownershipLines: number;
  /** The person's share of the module's attributed lines. */
  share: number | null;
  lastActiveAt: Date | null;
  risk: 'none' | 'single_owner' | 'orphaned';
}

export interface PrEvidence {
  number: number;
  title: string;
  kind: string;
  mergedAt: Date;
  /** Why the PR is listed (for example the effective lines of the largest change). */
  linesEffective: number;
}

export interface IssueEvidence {
  number: number;
  title: string;
  /** METRICS 4.4 engagement weight, 1 to 5. */
  weight: number;
}

export interface ReviewedPr {
  number: number;
  title: string;
  author: { personId: number; identity: string; displayName: string; linked: boolean } | null;
  /** `substantive`, or `approval` for a PR the person approved without a substantive review. */
  marker: 'substantive' | 'approval';
  firstResponder: boolean;
  /** When the counted review (the first substantive one, else the first approval) was submitted. */
  reviewedAt: Date;
}

/** A person on the other end of reviews (METRICS 5.2): PRs counted once each. */
export interface ReviewPartner {
  personId: number;
  /** URL slug: login, or `~<personId>`. */
  identity: string;
  displayName: string;
  avatarUrl: string | null;
  /** Distinct PRs on which the pair meets in a review (substantive or approval). */
  prs: number;
  /** Of which the reviewer left a substantive review. */
  substantive: number;
}

/** "Works most with": top partners each way, and how many there are in all. */
export interface PersonCollaborators {
  /** People whose PRs this person reviewed. */
  reviews: ReviewPartner[];
  /** People who reviewed this person's PRs. */
  reviewedBy: ReviewPartner[];
  reviewsTotal: number;
  reviewedByTotal: number;
}

export interface PersonCluster {
  id: number;
  name: string;
  nameSource: string;
  areaPath: string;
  areaName: string;
  prNumbers: number[];
  kindCounts: Record<string, number>;
  firstMergedAt: Date;
  lastMergedAt: Date;
}

/** `run_person_narratives` for the person (Task 14 writes it); absent when summaries were off. */
export interface PersonNarrative {
  headline: { text: string; prs: number[] } | null;
  themes: { title: string; description: string; prs: number[] }[];
  notable: { claim: string; prs: number[] }[];
  promptVersion: string;
  provider: string;
  model: string;
  /** The model that answered when a fallback served the request; null when it is `model`. */
  servedModel: string | null;
  claimsTotal: number;
  claimsDropped: number;
  generatedAt: Date;
}

export interface PersonOverview {
  facts: PersonFacts;
  /** Dense week Mondays of the activity chart, ascending. */
  weeks: string[];
  /** One value per week for each measure. */
  weekly: {
    prs: number[];
    commits: number[];
    reviews: number[];
    lines: number[];
    opened: number[];
  };
  /** One flag per week: the person had a contribution event in it. */
  activeWeek: boolean[];
  /** Weeks of the sparklines: those before the week the run finished, which is incomplete. */
  sparkWeekCount: number;
  evidence: {
    footprintAreas: AreaEvidence[];
    soleKnowledge: SoleKnowledgeEvidence[];
    /** Of which `soleKnowledge` lists the first few. */
    soleKnowledgeTotal: number;
    largestPrs: PrEvidence[];
    closedIssues: IssueEvidence[];
    reviewedPrs: ReviewedPr[];
    revertedPrs: PrEvidence[];
  };
  collaborators: PersonCollaborators;
  clusters: PersonCluster[];
  narrative: PersonNarrative | null;
}

export interface PersonPrRow {
  number: number;
  title: string;
  kind: string;
  kindSource: string;
  role: 'author' | 'coauthor';
  mergedAt: Date;
  linesEffective: number;
  /** One-line summary when summaries exist. */
  summary: string | null;
  areas: { path: string; name: string }[];
}

export interface PersonPrsTab {
  rows: PersonPrRow[];
  total: number;
  sort: { key: PersonPrsSort; dir: 'asc' | 'desc' };
}

export interface PersonReviewRow extends ReviewedPr {
  /** Review submissions by the person on the PR, context for the counts. */
  submissions: number;
}

export interface PersonReviewsTab {
  rows: PersonReviewRow[];
  total: number;
  sort: { key: PersonReviewsSort; dir: 'asc' | 'desc' };
}

export interface PersonAreaRow {
  path: string;
  name: string;
  isModule: boolean;
  /** HEAD snapshot. */
  survivingLines: number;
  /** The person's share of the area's attributed lines, a HEAD snapshot. */
  share: number;
  /** Effective lines added in the range; null where the area has no weekly series (deep, non-module). */
  linesAdded: number | null;
  /** All time. */
  lastChangeAt: Date;
}

export interface PersonTreemapModule {
  path: string;
  name: string;
  /** Source and test lines of the module's own files. */
  lines: number;
  /**
   * The person's share of the module's own files, in [0, 1]: their lines in the module minus their
   * lines in the modules nested directly in it, over the module's own source and test lines.
   */
  share: number;
  risk: 'none' | 'single_owner' | 'orphaned';
}

export interface PersonAreasTab {
  rows: PersonAreaRow[];
  total: number;
  sort: { key: PersonAreasSort; dir: 'asc' | 'desc' };
  modules: PersonTreemapModule[];
  /** True when the range hides weekly effective lines for some rows. */
  rangeLimited: boolean;
}

interface PersonProfileBase {
  run: RunInfo;
  person: PersonRef;
  range: PersonRange | null;
}

/** What `getPersonInRepo` returns: the shared header data plus the data of the requested tab. */
export type PersonInRepo = PersonProfileBase &
  (
    | { tab: 'overview'; overview: PersonOverview }
    | { tab: 'prs'; prs: PersonPrsTab }
    | { tab: 'reviews'; reviews: PersonReviewsTab }
    | { tab: 'areas'; areas: PersonAreasTab }
  ) & {
    /** All-time header facts: first and last contribution and active weeks. */
    header: {
      firstContributionAt: Date;
      lastContributionAt: Date;
      activeWeeks: number;
      prsMerged: number;
      reviewsSubstantive: number;
    };
  };
