import type { CreditShare, PersonId } from '../metrics/credits';

const DAY_MS = 24 * 60 * 60 * 1000;
export const CHURN_WINDOW_DAYS = 21;
/** Files with no live chunk are dropped after this many applied changes, bounding memory. */
const PRUNE_INTERVAL = 50_000;

/** One counted, non-sweep change of a file lineage, in chronological order. */
export interface LineageChange {
  /** The file lineage (`Lineage.terminal`). */
  key: string;
  /** Commit time in epoch milliseconds. */
  at: number;
  additions: number;
  deletions: number;
  /** The commit's credited persons. */
  credits: readonly CreditShare[];
}

export interface ChurnTotals {
  self: number;
  others: number;
}

/** Lines of one earlier addition chunk that a later change rewrote. */
export interface ChurnEvent {
  /** Owner of the rewritten lines. */
  personId: PersonId;
  /** Commit time of the rewritten chunk (epoch ms). */
  chunkAt: number;
  /** Rewritten by a commit the owner is credited on too. */
  self: number;
  others: number;
}

interface Chunk {
  at: number;
  lines: number;
  credits: readonly CreditShare[];
}

/**
 * Streaming churn (METRICS §3.5). For each change, in chronological order per file lineage: chunks
 * older than the window (strictly more than `windowDays` days before the change) expire; the
 * change's deletions consume the remaining chunks newest first; the lines consumed from a chunk
 * are churn of the chunk's credited persons (weighted by their share), `self` when that person is
 * also credited on the deleting commit and `others` otherwise; then the change's additions become
 * a new chunk. `onChurn` receives each rewrite.
 */
export function createChurnTracker(
  onChurn: (event: ChurnEvent) => void,
  windowDays = CHURN_WINDOW_DAYS,
): { apply(change: LineageChange): void } {
  const windowMs = windowDays * DAY_MS;
  const files = new Map<string, Chunk[]>();
  let applied = 0;

  const prune = (now: number): void => {
    for (const [key, chunks] of files) {
      const newest = chunks[chunks.length - 1];
      if (!newest || now - newest.at > windowMs) files.delete(key);
    }
  };

  return {
    apply(change) {
      applied += 1;
      if (applied % PRUNE_INTERVAL === 0) prune(change.at);
      const chunks = (files.get(change.key) ?? []).filter((c) => change.at - c.at <= windowMs);
      const deleting = new Set(change.credits.map((credit) => credit.personId));
      let remaining = change.deletions;
      while (remaining > 0 && chunks.length > 0) {
        const chunk = chunks[chunks.length - 1] as Chunk;
        const consumed = Math.min(remaining, chunk.lines);
        for (const { personId, share } of chunk.credits) {
          const lines = consumed * share;
          const isSelf = deleting.has(personId);
          onChurn({
            personId,
            chunkAt: chunk.at,
            self: isSelf ? lines : 0,
            others: isSelf ? 0 : lines,
          });
        }
        chunk.lines -= consumed;
        remaining -= consumed;
        if (chunk.lines === 0) chunks.pop();
      }
      if (change.additions > 0) {
        chunks.push({ at: change.at, lines: change.additions, credits: change.credits });
      }
      if (chunks.length > 0) files.set(change.key, chunks);
      else files.delete(change.key);
    },
  };
}

/** Batch form of `createChurnTracker`: churn lines per person, split self / others. */
export function computeChurn(
  changes: Iterable<LineageChange>,
  windowDays = CHURN_WINDOW_DAYS,
): Map<PersonId, ChurnTotals> {
  const totals = new Map<PersonId, ChurnTotals>();
  const tracker = createChurnTracker((event) => {
    const entry = totals.get(event.personId) ?? { self: 0, others: 0 };
    entry.self += event.self;
    entry.others += event.others;
    totals.set(event.personId, entry);
  }, windowDays);
  for (const change of changes) tracker.apply(change);
  return totals;
}
