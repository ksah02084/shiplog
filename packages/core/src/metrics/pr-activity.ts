import type { PrKind } from '../types';
import type { PersonId } from './credits';
import { median } from './median';
import type { ActivityTracker } from './tenure';
import type { PersonWeekly, WeeklyField } from './weekly';

const HOUR_MS = 60 * 60 * 1000;

export const PR_KINDS: readonly PrKind[] = [
  'feat',
  'fix',
  'refactor',
  'perf',
  'test',
  'docs',
  'chore',
  'other',
];

const MERGED_KIND_FIELD: Record<PrKind, WeeklyField> = {
  feat: 'prsMergedFeat',
  fix: 'prsMergedFix',
  refactor: 'prsMergedRefactor',
  perf: 'prsMergedPerf',
  test: 'prsMergedTest',
  docs: 'prsMergedDocs',
  chore: 'prsMergedChore',
  other: 'prsMergedOther',
};

export const emptyKindCounts = (): Record<PrKind, number> =>
  Object.fromEntries(PR_KINDS.map((kind) => [kind, 0])) as Record<PrKind, number>;

export interface PrActivityInput {
  number: number;
  authorPersonId: PersonId | null;
  kind: PrKind;
  createdAt: number;
  /** Set for merged PRs. */
  mergedAt: number | null;
  firstResponseAt: number | null;
  firstResponderPersonId: PersonId | null;
}

export interface PrTotals {
  prsOpened: number;
  prsMerged: number;
  prsByKind: Record<PrKind, number>;
  prMedianHoursToMerge: number | null;
  firstResponses: number;
  medianFirstResponseHours: number | null;
}

/**
 * Delivery and first-responder metrics per person (METRICS §4.1, §4.3, §5.3). `credits` lists the
 * credited persons of each merged PR. Also records each event in the weekly rollup and the
 * activity tracker: opened (week of creation), merged (week of merge, by kind), first response
 * (week of the response).
 */
export function computePrActivity(
  prs: readonly PrActivityInput[],
  credits: ReadonlyMap<number, readonly PersonId[]>,
  sinks: { weekly: PersonWeekly; activity: ActivityTracker },
): Map<PersonId, PrTotals> {
  const { weekly, activity } = sinks;
  const totals = new Map<PersonId, PrTotals>();
  const mergeHours = new Map<PersonId, number[]>();
  const responseHours = new Map<PersonId, number[]>();
  const entryOf = (personId: PersonId): PrTotals => {
    let entry = totals.get(personId);
    if (!entry) {
      entry = {
        prsOpened: 0,
        prsMerged: 0,
        prsByKind: emptyKindCounts(),
        prMedianHoursToMerge: null,
        firstResponses: 0,
        medianFirstResponseHours: null,
      };
      totals.set(personId, entry);
    }
    return entry;
  };
  const push = (map: Map<PersonId, number[]>, personId: PersonId, hours: number): void => {
    const list = map.get(personId);
    if (list) list.push(hours);
    else map.set(personId, [hours]);
  };

  for (const pr of prs) {
    if (pr.authorPersonId !== null) {
      entryOf(pr.authorPersonId).prsOpened += 1;
      weekly.add(pr.authorPersonId, pr.createdAt, 'prsOpened', 1);
      activity.record(pr.authorPersonId, pr.createdAt);
    }
    if (pr.mergedAt !== null) {
      for (const personId of credits.get(pr.number) ?? []) {
        const entry = entryOf(personId);
        entry.prsMerged += 1;
        entry.prsByKind[pr.kind] += 1;
        weekly.add(personId, pr.mergedAt, 'prsMerged', 1);
        weekly.add(personId, pr.mergedAt, MERGED_KIND_FIELD[pr.kind], 1);
        activity.record(personId, pr.mergedAt);
      }
      if (pr.authorPersonId !== null) {
        push(mergeHours, pr.authorPersonId, Math.max(0, pr.mergedAt - pr.createdAt) / HOUR_MS);
      }
    }
    if (pr.firstResponseAt !== null && pr.firstResponderPersonId !== null) {
      entryOf(pr.firstResponderPersonId).firstResponses += 1;
      weekly.add(pr.firstResponderPersonId, pr.firstResponseAt, 'firstResponses', 1);
      activity.record(pr.firstResponderPersonId, pr.firstResponseAt);
      push(
        responseHours,
        pr.firstResponderPersonId,
        Math.max(0, pr.firstResponseAt - pr.createdAt) / HOUR_MS,
      );
    }
  }
  for (const [personId, entry] of totals) {
    entry.prMedianHoursToMerge = median(mergeHours.get(personId) ?? []);
    entry.medianFirstResponseHours = median(responseHours.get(personId) ?? []);
  }
  return totals;
}
