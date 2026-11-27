import type { AreaDetail, AreaOwnership, PersonSlot } from '@shiplog/db/read';
import type { OwnershipBarInput } from '../components/charts/ownership-bar';
import type { WeeklyBarsData } from '../components/charts/weekly-bars';
import { slotOf } from './dashboard-view';
import { formatInteger } from './format';

// Adapters from the area DTO to what the area page's components take. Pure, so they are
// unit-tested without a database or a browser.

/** The ownership bar's input: owners coloured by the run's slots, the rest summed. */
export function toOwnershipBarInput(
  ownership: AreaOwnership,
  slots: readonly PersonSlot[],
): OwnershipBarInput {
  return {
    totalLines: ownership.totalLines,
    owners: ownership.owners.map((owner) => ({
      personId: owner.personId,
      name: owner.displayName,
      slot: slotOf(owner.personId, slots),
      lines: owner.survivingLines,
    })),
    otherPeople: ownership.otherPeople,
    bots: ownership.bots,
    unattributedLines: ownership.unattributedLines,
  };
}

/** The lines the owners table lists: people, the rest of the people and the bots, summed. */
export function listedLines(ownership: AreaOwnership): number {
  return (
    ownership.owners.reduce((total, owner) => total + owner.survivingLines, 0) +
    (ownership.otherPeople?.lines ?? 0) +
    (ownership.bots?.lines ?? 0)
  );
}

/** The weekly activity chart's input: one series per colour-slot person, then Others. */
export function toAreaWeeklyBarsData(activity: AreaDetail['activity']): WeeklyBarsData {
  return {
    metric: activity.metric,
    weeks: activity.weeks,
    series: activity.series.map((series) => ({
      key: series.personId === null ? 'others' : String(series.personId),
      name: series.name,
      slot: series.slot,
      values: series.values,
    })),
  };
}

/** `3 source · 2 test`: the file classes of an area, most files first. */
export function describeFileClasses(filesByClass: Readonly<Record<string, number>>): string {
  return Object.entries(filesByClass)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([name, count]) => `${formatInteger(count)} ${name}`)
    .join(' · ');
}

/** The pages of the PR list: how many there are and which neighbours exist. */
export function pageWindow(prs: { total: number; page: number; pageSize: number }): {
  pages: number;
  previous: number | null;
  next: number | null;
  first: number;
  last: number;
} {
  const pages = Math.max(1, Math.ceil(prs.total / prs.pageSize));
  const first = prs.total === 0 ? 0 : (prs.page - 1) * prs.pageSize + 1;
  return {
    pages,
    previous: prs.page > 1 ? prs.page - 1 : null,
    next: prs.page < pages ? prs.page + 1 : null,
    first,
    last: Math.min(prs.total, prs.page * prs.pageSize),
  };
}
