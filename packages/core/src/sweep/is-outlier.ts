import { COUNTED_CLASSES } from '../classify';
import type { FileClass } from '../types';

/** Per-file additions or deletions above this are outliers (METRICS §3.3). */
export const OUTLIER_LINE_THRESHOLD = 5000;

export interface OutlierCandidate {
  fileClass: FileClass;
  additions: number | null;
  deletions: number | null;
}

/** A single file change in a counted class with more than 5,000 added or deleted lines. */
export function isOutlier(change: OutlierCandidate): boolean {
  if (!COUNTED_CLASSES.has(change.fileClass)) return false;
  return (
    (change.additions ?? 0) > OUTLIER_LINE_THRESHOLD ||
    (change.deletions ?? 0) > OUTLIER_LINE_THRESHOLD
  );
}
