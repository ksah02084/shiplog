import { isoWeekStartMs, weeksBetween } from '../time';
import type { PersonId } from './credits';

const DAY_MS = 24 * 60 * 60 * 1000;

interface PersonActivity {
  first: number;
  last: number;
  weeks: Set<number>;
}

export interface Tenure {
  firstContributionAt: Date;
  lastContributionAt: Date;
  tenureDays: number;
  activeWeeks: number;
  activeWeekRatio: number;
}

export interface ActivityTracker {
  /** Registers a contribution event at `at` (epoch ms). */
  record(personId: PersonId, at: number): void;
  /** Tenure and active weeks (METRICS §6); undefined for a person with no events. */
  tenureOf(personId: PersonId): Tenure | undefined;
  /** Persons with at least one event, in id order. */
  people(): PersonId[];
}

/**
 * Collects contribution events per person (METRICS §6.1) and derives tenure and active weeks
 * (§6.2). Events: credited commits, PRs opened, credited merged PRs, the first substantive or
 * approval review per PR, issues closed, and PR first responses.
 */
export function createActivityTracker(): ActivityTracker {
  const byPerson = new Map<PersonId, PersonActivity>();
  return {
    record(personId, at) {
      const entry = byPerson.get(personId);
      if (!entry) {
        byPerson.set(personId, { first: at, last: at, weeks: new Set([isoWeekStartMs(at)]) });
        return;
      }
      entry.first = Math.min(entry.first, at);
      entry.last = Math.max(entry.last, at);
      entry.weeks.add(isoWeekStartMs(at));
    },
    tenureOf(personId) {
      const entry = byPerson.get(personId);
      if (!entry) return undefined;
      const first = new Date(entry.first);
      const last = new Date(entry.last);
      return {
        firstContributionAt: first,
        lastContributionAt: last,
        tenureDays: Math.floor((entry.last - entry.first) / DAY_MS) + 1,
        activeWeeks: entry.weeks.size,
        activeWeekRatio: entry.weeks.size / weeksBetween(first, last),
      };
    },
    people: () => [...byPerson.keys()].sort((a, b) => a - b),
  };
}
