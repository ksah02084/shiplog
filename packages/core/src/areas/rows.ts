import { OWNERSHIP_CLASSES } from '../classify';
import type { AreaCommitStats } from '../metrics/commit-aggregate';
import type { FileClass } from '../types';
import type { ModuleAssignment, ModuleKind } from './modules';
import type { AreaTree } from './tree';

/** Non-module areas deeper than this have no weekly rows. */
export const WEEKLY_AREA_MAX_DEPTH = 2;

const FILE_CLASSES: readonly FileClass[] = [
  'source',
  'test',
  'docs',
  'config',
  'generated',
  'vendored',
  'lockfile',
  'binary',
];

export const emptyClassCounts = (): Record<string, number> =>
  Object.fromEntries(FILE_CLASSES.map((fileClass) => [fileClass, 0]));

/** A file of the HEAD snapshot. */
export interface HeadFile {
  path: string;
  fileClass: FileClass;
  lineCount: number;
}

/** `run_areas` without the run id; ownership columns are filled by the blame stage. */
export interface AreaRow {
  id: number;
  path: string;
  parentId: number | null;
  depth: number;
  name: string;
  isModule: boolean;
  moduleKind: ModuleKind | null;
  manifest: string | null;
  fileCount: number;
  filesByClass: Record<string, number>;
  ownershipLines: number;
  survivingAttributedLines: number;
  contributors: number;
  commits: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
  firstActivityAt: Date | null;
  lastActivityAt: Date | null;
  busFactor: number | null;
  topOwnerPersonId: number | null;
  topOwnerShare: number | null;
  topOwnerLastActiveAt: Date | null;
  risk: 'none' | 'single_owner' | 'orphaned';
  ownershipCoverage: number;
}

/**
 * Areas that get weekly rows (DATA_MODEL `run_area_person_weekly`): the root, areas at depth 2 or
 * less, and module areas with all their ancestors. Deeper non-module areas are summarized by their
 * module's series, which bounds the table without a data-dependent cut.
 */
export function weeklyAreaIds(tree: AreaTree, modules: ModuleAssignment): Set<number> {
  const ids = new Set<number>();
  const moduleIds = new Set(modules.modules.map((module) => tree.idOfDir(module.path) ?? 0));
  for (const area of tree.areas) {
    if (area.depth <= WEEKLY_AREA_MAX_DEPTH) ids.add(area.id);
    if (moduleIds.has(area.id)) for (const id of tree.chainOf(area.id)) ids.add(id);
  }
  return ids;
}

/** For each area id, the area id of the module that owns it (the deepest module on its path). */
export function moduleAreaIds(tree: AreaTree, modules: ModuleAssignment): number[] {
  return tree.areas.map((area) => tree.idOfDir(modules.moduleOf(area.path)) ?? 0);
}

/**
 * The directory tree with module flags, HEAD file counts by class and source+test line counts
 * (all subtree totals, METRICS §8.1) and the commit-derived area stats (§3). Areas without
 * activity get zeros.
 */
export function buildAreaRows(input: {
  tree: AreaTree;
  modules: ModuleAssignment;
  headFiles: readonly HeadFile[];
  stats: readonly AreaCommitStats[];
}): AreaRow[] {
  const { tree } = input;
  const moduleByPath = new Map(input.modules.modules.map((module) => [module.path, module]));
  const files = tree.areas.map(() => ({ count: 0, byClass: emptyClassCounts(), lines: 0 }));
  for (const file of input.headFiles) {
    for (const id of tree.chainOf(tree.deepestAreaId(file.path))) {
      const entry = files[id];
      if (!entry) continue;
      entry.count += 1;
      entry.byClass[file.fileClass] = (entry.byClass[file.fileClass] ?? 0) + 1;
      if (OWNERSHIP_CLASSES.has(file.fileClass)) entry.lines += file.lineCount;
    }
  }
  const statsById = new Map(input.stats.map((stats) => [stats.areaId, stats]));
  return tree.areas.map((area) => {
    const module = moduleByPath.get(area.path);
    const entry = files[area.id];
    const stats = statsById.get(area.id);
    return {
      id: area.id,
      path: area.path,
      parentId: area.parentId,
      depth: area.depth,
      name: area.name,
      isModule: module !== undefined,
      moduleKind: module?.kind ?? null,
      manifest: module?.manifest ?? null,
      fileCount: entry?.count ?? 0,
      filesByClass: entry?.byClass ?? emptyClassCounts(),
      ownershipLines: entry?.lines ?? 0,
      survivingAttributedLines: 0,
      contributors: stats?.contributors ?? 0,
      commits: stats?.commits ?? 0,
      linesAddedEffective: stats?.linesAddedEffective ?? 0,
      linesDeletedEffective: stats?.linesDeletedEffective ?? 0,
      firstActivityAt: stats?.firstActivityAt != null ? new Date(stats.firstActivityAt) : null,
      lastActivityAt: stats?.lastActivityAt != null ? new Date(stats.lastActivityAt) : null,
      busFactor: null,
      topOwnerPersonId: null,
      topOwnerShare: null,
      topOwnerLastActiveAt: null,
      risk: 'none',
      ownershipCoverage: 0,
    };
  });
}
