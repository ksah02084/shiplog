import { isoWeekStartMs, weekKey } from '../time';
import { getOrCreate } from '../util';
import type { PersonId } from './credits';

/** Additive per-week columns of `run_person_weekly` (DATA_MODEL §7). */
export const WEEKLY_FIELDS = [
  'commits',
  'linesAddedEffective',
  'linesDeletedEffective',
  'survivingLines',
  'linesAddedOwnership',
  'churnLines',
  'prsOpened',
  'prsMerged',
  'prsMergedFeat',
  'prsMergedFix',
  'prsMergedRefactor',
  'prsMergedPerf',
  'prsMergedTest',
  'prsMergedDocs',
  'prsMergedChore',
  'prsMergedOther',
  'reviewsSubstantive',
  'reviewsApprovalOnly',
  'firstResponses',
  'issuesClosed',
  'issuesClosedWeighted',
] as const;

export type WeeklyField = (typeof WEEKLY_FIELDS)[number];
export type WeeklyCounts = Record<WeeklyField, number>;

export interface PersonWeeklyRow extends WeeklyCounts {
  personId: PersonId;
  /** Monday of the ISO week, `YYYY-MM-DD`. */
  week: string;
}

export interface PersonWeekly {
  /** Adds `amount` to `field` in the ISO week (UTC) containing `at` (epoch ms). */
  add(personId: PersonId, at: number, field: WeeklyField, amount: number): void;
  /** Rows with at least one non-zero value, ordered by person then week. */
  rows(): PersonWeeklyRow[];
}

const emptyCounts = (): WeeklyCounts =>
  Object.fromEntries(WEEKLY_FIELDS.map((field) => [field, 0])) as WeeklyCounts;

/** Weekly rollup of one run (METRICS §9): additive metrics bucketed by ISO week. */
export function createPersonWeekly(): PersonWeekly {
  const byPerson = new Map<PersonId, Map<number, WeeklyCounts>>();
  return {
    add(personId, at, field, amount) {
      const weeks = getOrCreate(byPerson, personId, () => new Map<number, WeeklyCounts>());
      getOrCreate(weeks, isoWeekStartMs(at), emptyCounts)[field] += amount;
    },
    rows() {
      const rows: PersonWeeklyRow[] = [];
      for (const personId of [...byPerson.keys()].sort((a, b) => a - b)) {
        const weeks = byPerson.get(personId) as Map<number, WeeklyCounts>;
        for (const week of [...weeks.keys()].sort((a, b) => a - b)) {
          const counts = weeks.get(week) as WeeklyCounts;
          if (WEEKLY_FIELDS.some((field) => counts[field] !== 0)) {
            rows.push({ personId, week: weekKey(week), ...counts });
          }
        }
      }
      return rows;
    },
  };
}
