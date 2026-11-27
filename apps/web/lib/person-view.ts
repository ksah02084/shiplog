import type { PersonMetric, PersonOverview, PersonTreemapModule } from '@shiplog/db/read';
import type { AreasTreemapData } from '../components/charts/areas-treemap';
import type { WeeklyBarsData } from '../components/charts/weekly-bars';

// Adapters from the person DTOs to what the profile's components take. Pure, so they are
// unit-tested without a database or a browser.

export type DimensionId =
  | 'footprint'
  | 'knowledge'
  | 'delivery'
  | 'collaboration'
  | 'durability'
  | 'sustainability';

/** The fixed order of the six impact cards (METRICS 7). Never sorted by any figure. */
export const DIMENSION_ORDER: readonly DimensionId[] = [
  'footprint',
  'knowledge',
  'delivery',
  'collaboration',
  'durability',
  'sustainability',
];

/**
 * A reviewer-first profile: over the whole history the person has reviewed at least twice as many
 * PRs substantively as they merged (and at least five), so their delivery card is not where their work shows. It is a fact about
 * presentation order only; no figure is combined or ranked (ADR 0005). Uses the all-time figures,
 * so the layout does not change when the date range does.
 */
export function isReviewerFirst(header: {
  prsMerged: number;
  reviewsSubstantive: number;
}): boolean {
  return header.reviewsSubstantive >= 5 && header.reviewsSubstantive >= 2 * header.prsMerged;
}

/** Collaboration comes first for a reviewer-first profile; otherwise the fixed order. */
export function dimensionOrder(reviewerFirst: boolean): DimensionId[] {
  return reviewerFirst
    ? ['collaboration', ...DIMENSION_ORDER.filter((id) => id !== 'collaboration')]
    : [...DIMENSION_ORDER];
}

/** Labels of the activity measures, as the chart title and the metric links say them. */
export const PERSON_METRIC_LABELS: Record<PersonMetric, string> = {
  prs: 'Merged PRs',
  commits: 'Commits',
  reviews: 'Substantive reviews',
};

/** The one-series bar chart (and table) of the chosen measure, in the accent colour (UI 2.4). */
export function toPersonBarsData(
  overview: Pick<PersonOverview, 'weeks' | 'weekly'>,
  metric: PersonMetric,
  personName: string,
): WeeklyBarsData {
  return {
    metric,
    weeks: overview.weeks,
    series: [
      {
        key: 'person',
        name: personName,
        slot: null,
        accent: true,
        values: overview.weekly[metric],
      },
    ],
  };
}

/** The weekly values of a sparkline: only the weeks before the one the run finished in. */
export function sparkValues(values: readonly number[], count: number): number[] {
  return values.slice(0, count);
}

/**
 * The treemap of a person's areas: every module shaded by the person's share of its own files
 * (METRICS 7.1 `own_share`), in three accent steps with gray for none. The tile and tooltip say
 * the share, so colour is never the only carrier.
 */
export function toPersonTreemapData(
  modules: readonly PersonTreemapModule[],
  personName: string,
): AreasTreemapData {
  return {
    personName,
    summaryNote: `Tiles are shaded by the share of the module's own files that ${personName} holds.`,
    modules: modules.map((module) => ({
      path: module.path,
      name: module.name,
      lines: module.lines,
      ownerSlot: null,
      ownerName: null,
      ownerShare: null,
      risk: module.risk,
      personShare: module.share,
    })),
  };
}

/** How many of the drawn modules (those with lines of their own) the person holds any of. */
export function countHeldModules(modules: readonly PersonTreemapModule[]): {
  held: number;
  drawn: number;
} {
  const drawn = modules.filter((module) => module.lines > 0);
  return { held: drawn.filter((module) => module.share > 0).length, drawn: drawn.length };
}

/**
 * The weeks of the sustainability strip. It stops before the week the run finished, which is
 * incomplete (as the sparklines do). All time, it also ends at the person's last active week, so
 * "active in N of M weeks" is the active-week ratio's own count and span (METRICS 6.2); in a range
 * it is the range's complete weeks.
 */
export function stripWeeks(
  overview: Pick<PersonOverview, 'weeks' | 'activeWeek' | 'sparkWeekCount'>,
  allTime: boolean,
): { weeks: string[]; active: boolean[] } {
  let end = overview.sparkWeekCount;
  if (allTime) {
    const lastActive = overview.activeWeek.slice(0, end).lastIndexOf(true);
    end = lastActive + 1;
  }
  return { weeks: overview.weeks.slice(0, end), active: overview.activeWeek.slice(0, end) };
}

/** The direction a click on a column header leads to: reversed if active, else the column's own. */
export function nextSortDir(
  current: { key: string; dir: 'asc' | 'desc' },
  key: string,
  naturalDir: (key: string) => 'asc' | 'desc',
): 'asc' | 'desc' {
  if (current.key !== key) return naturalDir(key);
  return current.dir === 'asc' ? 'desc' : 'asc';
}
