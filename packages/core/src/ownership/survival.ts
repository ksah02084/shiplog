import { MIN_RATE_LINES } from '../metrics/person-rows';

/** `min(1, surviving / added)`, null when the person added fewer than 50 ownership lines. */
export function survivalRate(survivingLines: number, linesAddedOwnership: number): number | null {
  if (linesAddedOwnership < MIN_RATE_LINES) return null;
  return Math.min(1, survivingLines / linesAddedOwnership);
}

/** Share of a total; 0 for an empty total. */
export function shareOf(lines: number, total: number): number {
  return total > 0 ? lines / total : 0;
}

/** Blamed over total lines; 1 when there is nothing to blame. */
export function ownershipCoverage(blamedLines: number, totalLines: number): number {
  return totalLines > 0 ? Math.min(1, blamedLines / totalLines) : 1;
}
