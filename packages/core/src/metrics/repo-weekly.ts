import { isoWeekStartMs, weekKey } from '../time';
import { getOrCreate } from '../util';

/** Additive per-week columns of `run_repo_weekly` (DATA_MODEL §7). */
export const REPO_WEEKLY_FIELDS = [
  'commits',
  'prsMerged',
  'linesAddedEffective',
  'linesDeletedEffective',
  'issuesClosed',
  'reviewsSubstantive',
] as const;

export type RepoWeeklyField = (typeof REPO_WEEKLY_FIELDS)[number];
export type RepoWeeklyCounts = Record<RepoWeeklyField, number>;

export interface RepoWeeklyRow extends RepoWeeklyCounts {
  /** Monday of the ISO week, `YYYY-MM-DD`. */
  week: string;
  /** Distinct non-bot people with any activity that week. */
  contributors: number;
}

export interface RepoWeekly {
  /** Adds `amount` to `field` in the ISO week (UTC) containing `at` (epoch ms). */
  add(at: number, field: RepoWeeklyField, amount: number): void;
  /**
   * Rows with at least one non-zero value, ordered by week. `contributors` maps a week
   * (`YYYY-MM-DD`) to the number of distinct non-bot people active in it.
   */
  rows(contributors: ReadonlyMap<string, number>): RepoWeeklyRow[];
}

const emptyCounts = (): RepoWeeklyCounts =>
  Object.fromEntries(REPO_WEEKLY_FIELDS.map((field) => [field, 0])) as RepoWeeklyCounts;

/**
 * Repository-level weekly series of one run (DATA_MODEL §8). Callers add only non-bot activity: a
 * commit, merged PR, issue or review counts when at least one credited person is not a bot, and
 * lines are the non-bot share, so the sum over all weeks equals the all-time non-bot figure.
 */
export function createRepoWeekly(): RepoWeekly {
  const weeks = new Map<number, RepoWeeklyCounts>();
  return {
    add(at, field, amount) {
      getOrCreate(weeks, isoWeekStartMs(at), emptyCounts)[field] += amount;
    },
    rows(contributors) {
      const byKey = new Map<string, RepoWeeklyCounts>();
      for (const [ms, counts] of weeks) byKey.set(weekKey(ms), counts);
      const keys = new Set([...byKey.keys(), ...contributors.keys()]);
      const rows: RepoWeeklyRow[] = [];
      for (const week of [...keys].sort()) {
        const counts = byKey.get(week) ?? emptyCounts();
        const people = contributors.get(week) ?? 0;
        if (people > 0 || REPO_WEEKLY_FIELDS.some((field) => counts[field] !== 0)) {
          rows.push({ week, contributors: people, ...counts });
        }
      }
      return rows;
    },
  };
}

/**
 * Adds the non-commit events to the series: merged PRs (a PR counts when at least one credited
 * person is not a bot), issues closed through such PRs (each issue once, in the week of its
 * earliest qualifying PR) and substantive reviews by non-bot reviewers. The same rules as
 * `buildRepoStatsRow`, so the weekly sums equal the stored totals.
 */
export function addRepoWeeklyEvents(
  repoWeekly: RepoWeekly,
  input: {
    mergedPrs: readonly { mergedAt: number; credits: readonly number[] }[];
    issueCredits: readonly { personId: number; issueNumber: number; mergedAt: number }[];
    reviewEvents: readonly { personId: number; kind: string; at: number }[];
    isBot: (personId: number) => boolean;
  },
): void {
  for (const pr of input.mergedPrs) {
    if (pr.credits.every(input.isBot)) continue;
    repoWeekly.add(pr.mergedAt, 'prsMerged', 1);
  }
  const issueWeeks = new Map<number, number>();
  for (const credit of input.issueCredits) {
    if (input.isBot(credit.personId)) continue;
    const seen = issueWeeks.get(credit.issueNumber);
    issueWeeks.set(
      credit.issueNumber,
      seen === undefined ? credit.mergedAt : Math.min(seen, credit.mergedAt),
    );
  }
  for (const mergedAt of issueWeeks.values()) repoWeekly.add(mergedAt, 'issuesClosed', 1);
  for (const event of input.reviewEvents) {
    if (event.kind === 'substantive' && !input.isBot(event.personId)) {
      repoWeekly.add(event.at, 'reviewsSubstantive', 1);
    }
  }
}

/** Distinct non-bot people with a row in each week of the per-person weekly rollup. */
export function contributorsByWeek(
  personWeekly: readonly { personId: number; week: string }[],
  isBot: (personId: number) => boolean,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of personWeekly) {
    if (!isBot(row.personId)) counts.set(row.week, (counts.get(row.week) ?? 0) + 1);
  }
  return counts;
}
