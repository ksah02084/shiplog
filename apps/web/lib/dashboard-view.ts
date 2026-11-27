import type { DashboardModule, PersonSlot, RepoDashboard } from '@shiplog/db/read';
import type { AreasTreemapData } from '../components/charts/areas-treemap';
import type { WeeklyBarsData } from '../components/charts/weekly-bars';

// Adapters from the dashboard DTO to what the chart builders and tables take. Pure, so they are
// unit-tested without a database or a browser.

/** The weekly activity chart's input: one series per colour-slot person, then Others. */
export function toWeeklyBarsData(
  dashboard: Pick<RepoDashboard, 'weeks' | 'activity'>,
): WeeklyBarsData {
  return {
    metric: dashboard.activity.metric,
    weeks: dashboard.weeks,
    series: dashboard.activity.series.map((series) => ({
      key: series.personId === null ? 'others' : String(series.personId),
      name: series.name,
      slot: series.slot,
      values: series.values,
    })),
  };
}

/** The colour slot (1-7) of a person, or null for "Others". */
export function slotOf(personId: number | null, slots: readonly PersonSlot[]): number | null {
  if (personId === null) return null;
  return slots.find((slot) => slot.personId === personId)?.slot ?? null;
}

/** The treemap's input: modules coloured by their top owner's slot. */
export function toTreemapData(
  modules: readonly DashboardModule[],
  slots: readonly PersonSlot[],
): AreasTreemapData {
  return {
    modules: modules.map((module) => ({
      path: module.path,
      name: module.name,
      lines: module.ownershipLines,
      ownerSlot: slotOf(module.topOwner?.personId ?? null, slots),
      ownerName: module.topOwner?.displayName ?? null,
      ownerShare: module.topOwnerShare,
      risk: module.risk,
    })),
  };
}

export type RefreshState =
  | { kind: 'available' }
  | { kind: 'active' }
  | { kind: 'cooldown'; until: Date };

const MINUTE_MS = 60_000;

/**
 * Whether the Refresh button works (UI 4.3): not while a run is queued or running, and not within
 * the cooldown after the live run finished. Mirrors `requestAnalysis`, which stays authoritative.
 */
export function refreshState(input: {
  finishedAt: Date;
  now: Date;
  cooldownMinutes: number;
  hasActiveRun: boolean;
}): RefreshState {
  if (input.hasActiveRun) return { kind: 'active' };
  const until = new Date(input.finishedAt.getTime() + input.cooldownMinutes * MINUTE_MS);
  return until.getTime() > input.now.getTime()
    ? { kind: 'cooldown', until }
    : { kind: 'available' };
}
