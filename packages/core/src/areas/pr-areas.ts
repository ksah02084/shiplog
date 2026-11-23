import { COUNTED_CLASSES } from '../classify';
import { isOutlier } from '../sweep';
import type { FileClass } from '../types';
import type { AreaTree } from './tree';

export interface PrFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface PrAreas {
  /** Counted, non-outlier changed lines (additions + deletions). */
  linesEffective: number;
  /** The module with the most effective lines (ties: lowest area id); null without counted files. */
  primaryAreaId: number | null;
  /** Every module with at least one counted file, ascending. */
  moduleAreaIds: number[];
  /** Every area (directory, with all its ancestors) with at least one counted file, ascending. */
  areaIds: number[];
}

/**
 * Maps a PR's files to areas by their path at PR time (METRICS §8.4): each file belongs to the
 * deepest HEAD directory containing it, and so to that directory's module. `primaryAreaId` is the
 * module with the most effective lines; files in non-counted classes and outliers add no lines.
 */
export function summarizePrFiles(
  files: readonly PrFile[],
  ctx: {
    tree: AreaTree;
    moduleAreaOf: (areaId: number) => number;
    classOf: (path: string) => FileClass;
  },
): PrAreas {
  const moduleLines = new Map<number, number>();
  const areas = new Set<number>();
  let linesEffective = 0;
  for (const file of files) {
    const fileClass = ctx.classOf(file.path);
    if (!COUNTED_CLASSES.has(fileClass)) continue;
    const areaId = ctx.tree.deepestAreaId(file.path);
    for (const id of ctx.tree.chainOf(areaId)) areas.add(id);
    const lines = isOutlier({ fileClass, additions: file.additions, deletions: file.deletions })
      ? 0
      : file.additions + file.deletions;
    linesEffective += lines;
    const moduleId = ctx.moduleAreaOf(areaId);
    moduleLines.set(moduleId, (moduleLines.get(moduleId) ?? 0) + lines);
  }
  let primaryAreaId: number | null = null;
  for (const [moduleId, lines] of moduleLines) {
    const best = primaryAreaId === null ? -1 : (moduleLines.get(primaryAreaId) as number);
    if (lines > best || (lines === best && primaryAreaId !== null && moduleId < primaryAreaId)) {
      primaryAreaId = moduleId;
    }
  }
  return {
    linesEffective,
    primaryAreaId,
    moduleAreaIds: [...moduleLines.keys()].sort((a, b) => a - b),
    areaIds: [...areas].sort((a, b) => a - b),
  };
}
