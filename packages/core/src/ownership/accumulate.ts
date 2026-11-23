import type { CreditShare, PersonId } from '../metrics/credits';
import { isoWeekStartMs, weekKey } from '../time';
import { getOrCreate } from '../util';
import {
  type AreaRisk,
  busFactor,
  rankOwners,
  riskFor,
  SINGLE_OWNER_MIN_LINES,
} from './bus-factor';
import { ownershipCoverage, shareOf } from './survival';

/** A blamed commit that can be credited: in scanned history, not a sweep, with credited persons. */
export interface BlamedCommit {
  /** Author date, epoch ms; buckets surviving lines into weeks. */
  authoredAt: number;
  credits: readonly CreditShare[];
}

export interface OwnershipPerson {
  isBot: boolean;
  /** Epoch ms of the person's last contribution (METRICS §6.1). */
  lastContributionAt: number | null;
}

export interface OwnershipArea {
  id: number;
  parentId: number | null;
  isModule: boolean;
  /** Id of the module that owns the area's files (the deepest module on its path). */
  moduleId: number;
  /** Source and test lines of the files directly in this area (not the subtree). */
  ownershipLines: number;
  /** The part of `ownershipLines` in files that were blamed successfully. */
  blamedLines: number;
}

export interface OwnershipInput {
  /** Every area, indexed by area id; a parent has a lower id than its children. */
  areas: readonly OwnershipArea[];
  /** Blamed lines are multiplied by the factor of their module (`extrapolate`); 1 when not sampled. */
  scaleOfModule(moduleId: number): number;
  /**
   * True when `scaleOfModule` extrapolates. Plain directories are then scaled by their own
   * `lines / blamed lines` instead of their module's factor, which could push them past their size.
   */
  extrapolated: boolean;
  /** Credited commits by sha; a sha that is missing is unattributed. */
  commits: ReadonlyMap<string, BlamedCommit>;
  people: ReadonlyMap<PersonId, OwnershipPerson>;
  asOf: Date;
}

export interface PersonOwnership {
  personId: PersonId;
  survivingLines: number;
  /** Share of all source and test lines at HEAD, unattributed ones included (METRICS §7.1). */
  survivingShare: number;
  modulesTopOwner: number;
  modulesSoleKnowledge: number;
}

export interface AreaPersonOwnership {
  areaId: number;
  personId: PersonId;
  survivingLines: number;
  survivingShare: number;
  /** Oldest and newest author date (epoch ms) of the commits behind these lines. */
  firstAuthoredAt: number;
  lastAuthoredAt: number;
}

export interface AreaOwnership {
  areaId: number;
  /** Modules only: source and test lines of the module's own files; null for other areas. */
  moduleOwnershipLines: number | null;
  survivingAttributedLines: number;
  ownershipCoverage: number;
  /** Modules only. */
  busFactor: number | null;
  topOwnerPersonId: PersonId | null;
  topOwnerShare: number | null;
  /** Author date (epoch ms) of the newest commit behind the top owner's lines in the area. */
  topOwnerLastAuthoredAt: number | null;
  risk: AreaRisk;
}

export interface OwnershipResult {
  persons: PersonOwnership[];
  /** Surviving lines by authoring week (Monday, `YYYY-MM-DD`). */
  weekly: { personId: PersonId; week: string; survivingLines: number }[];
  areaPersons: AreaPersonOwnership[];
  /** One row per area, in area id order. */
  areas: AreaOwnership[];
  survivingLinesAttributed: number;
  modulesAtRisk: number;
}

export interface OwnershipAccumulator {
  /** Adds `lines` blamed to `sha` in files directly in `areaId`. Unknown shas stay unattributed. */
  add(areaId: number, sha: string, lines: number): void;
  finish(): OwnershipResult;
}

type LineMap = Map<PersonId, number>;
interface Range {
  first: number;
  last: number;
}
type RangeMap = Map<PersonId, Range>;

const addTo = (map: LineMap, personId: PersonId, lines: number): void => {
  map.set(personId, (map.get(personId) ?? 0) + lines);
};

function widen(map: RangeMap, personId: PersonId, at: number): void {
  const range = map.get(personId);
  if (!range) map.set(personId, { first: at, last: at });
  else {
    range.first = Math.min(range.first, at);
    range.last = Math.max(range.last, at);
  }
}

interface Leaves {
  /** Lines scaled by the factor of their module; module rows and person totals use these. */
  scaled: Map<number, LineMap>;
  /** Unscaled lines; only kept when extrapolating, for plain directories. */
  raw: Map<number, LineMap>;
  ranges: Map<number, RangeMap>;
  weekly: Map<PersonId, Map<number, number>>;
}

/**
 * Turns blamed segments into ownership figures (METRICS §3.4, §7.1, §7.2). A segment of `k` lines
 * from commit `c` gives `k / n` lines to each of the `n` credited persons of `c`; lines of
 * commits that cannot be credited stay unattributed. Segments arrive as (area, commit, lines)
 * in any order, so callers can stream them. Module figures (bus factor, top owner, risk) cover the
 * files that belong to the module itself, so each file counts for exactly one module (§8.2); other
 * area figures are subtree totals, like the rest of `run_areas`.
 */
export function createOwnershipAccumulator(input: OwnershipInput): OwnershipAccumulator {
  const { areas } = input;
  const leaves: Leaves = {
    scaled: new Map(),
    raw: new Map(),
    ranges: new Map(),
    weekly: new Map(),
  };

  return {
    add(areaId, sha, lines) {
      const commit = input.commits.get(sha);
      const moduleId = areas[areaId]?.moduleId;
      if (!commit || moduleId === undefined) return;
      const scale = input.scaleOfModule(moduleId);
      const week = isoWeekStartMs(commit.authoredAt);
      const scaled = getOrCreate(leaves.scaled, areaId, () => new Map());
      const raw = input.extrapolated ? getOrCreate(leaves.raw, areaId, () => new Map()) : null;
      const ranges = getOrCreate(leaves.ranges, areaId, () => new Map());
      for (const { personId, share } of commit.credits) {
        addTo(scaled, personId, lines * scale * share);
        if (raw) addTo(raw, personId, lines * share);
        widen(ranges, personId, commit.authoredAt);
        const weeks = getOrCreate(leaves.weekly, personId, () => new Map<number, number>());
        weeks.set(week, (weeks.get(week) ?? 0) + lines * scale * share);
      }
    },
    finish: () => summarize(input, leaves),
  };
}

const isHuman = (people: OwnershipInput['people'], personId: PersonId): boolean =>
  people.get(personId)?.isBot !== true;

/** Merges the leaf map of every area into the area itself and all its ancestors. */
function rollUp<T>(
  areas: readonly OwnershipArea[],
  leaf: ReadonlyMap<number, T>,
  merge: (into: T, from: T) => void,
  create: () => T,
): T[] {
  const rolled = areas.map(create);
  for (const area of areas) {
    const from = leaf.get(area.id);
    if (from === undefined) continue;
    for (let up: OwnershipArea | undefined = area; up; up = areas[up.parentId ?? -1]) {
      merge(rolled[up.id] as T, from);
    }
  }
  return rolled;
}

function sumLines(lines: LineMap): number {
  let sum = 0;
  for (const value of lines.values()) sum += value;
  return sum;
}

function mergeLines(into: LineMap, from: LineMap, factor = 1): void {
  for (const [personId, lines] of from) addTo(into, personId, lines * factor);
}

function mergeRanges(into: RangeMap, from: RangeMap): void {
  for (const [personId, range] of from) {
    widen(into, personId, range.first);
    widen(into, personId, range.last);
  }
}

/** Subtree line maps per area: module rows keep module scaling, plain directories their own. */
function subtreeLines(input: OwnershipInput, leaves: Leaves, totals: Totals[]): LineMap[] {
  const { areas } = input;
  const roll = (source: ReadonlyMap<number, LineMap>): LineMap[] =>
    rollUp(
      areas,
      source,
      (into, from) => mergeLines(into, from),
      () => new Map(),
    );
  const moduleScaled = roll(leaves.scaled);
  if (!input.extrapolated) return moduleScaled;
  const raw = roll(leaves.raw);
  return areas.map((area, index) => {
    if (area.isModule) return moduleScaled[index] as LineMap;
    const total = totals[index] as Totals;
    const scaled: LineMap = new Map();
    mergeLines(scaled, raw[index] as LineMap, total.blamed > 0 ? total.lines / total.blamed : 0);
    return scaled;
  });
}

interface Totals {
  lines: number;
  blamed: number;
}

function summarize(input: OwnershipInput, leaves: Leaves): OwnershipResult {
  const { areas, people } = input;
  const totals: Totals[] = areas.map(() => ({ lines: 0, blamed: 0 }));
  const moduleOwn = new Map<number, LineMap>();
  const moduleTotal = new Map<number, number>();
  for (const area of areas) {
    for (let up: OwnershipArea | undefined = area; up; up = areas[up.parentId ?? -1]) {
      (totals[up.id] as Totals).lines += area.ownershipLines;
      (totals[up.id] as Totals).blamed += area.blamedLines;
    }
    moduleTotal.set(area.moduleId, (moduleTotal.get(area.moduleId) ?? 0) + area.ownershipLines);
    const owners = leaves.scaled.get(area.id);
    if (owners)
      mergeLines(
        getOrCreate(moduleOwn, area.moduleId, () => new Map()),
        owners,
      );
  }
  const subtree = subtreeLines(input, leaves, totals);
  const subtreeRanges = rollUp(areas, leaves.ranges, mergeRanges, () => new Map());
  const ownershipLinesTotal = (totals[0] as Totals).lines;

  const topOwnerCounts = new Map<PersonId, { top: number; sole: number }>();
  let modulesAtRisk = 0;
  const areaRows: AreaOwnership[] = areas.map((area, index) => {
    const total = totals[index] as Totals;
    const everyone = area.isModule ? moduleOwn.get(area.id) : subtree[index];
    const humans = rankOwners(
      [...(everyone ?? [])]
        .filter(([personId]) => isHuman(people, personId))
        .map(([personId, lines]) => ({ personId, lines })),
    );
    const humanTotal = humans.reduce((sum, owner) => sum + owner.lines, 0);
    const top = humans[0];
    const bus = area.isModule ? busFactor(humans) : null;
    const moduleLines = area.isModule ? (moduleTotal.get(area.id) ?? 0) : null;
    const risk = area.isModule
      ? riskFor(
          {
            busFactor: bus,
            ownershipLines: moduleLines ?? 0,
            topOwnersLastActiveAt: humans
              .slice(0, bus ?? 0)
              .map((owner) => people.get(owner.personId)?.lastContributionAt ?? null),
          },
          input.asOf,
        )
      : 'none';
    if (risk !== 'none') modulesAtRisk += 1;
    if (area.isModule && top) {
      const counts = getOrCreate(topOwnerCounts, top.personId, () => ({ top: 0, sole: 0 }));
      counts.top += 1;
      // Sole knowledge is only a risk worth counting in a module of some size (METRICS §7.2).
      if (bus === 1 && (moduleLines ?? 0) >= SINGLE_OWNER_MIN_LINES) counts.sole += 1;
    }
    return {
      areaId: area.id,
      moduleOwnershipLines: moduleLines,
      survivingAttributedLines: sumLines(subtree[index] as LineMap),
      ownershipCoverage: ownershipCoverage(total.blamed, total.lines),
      busFactor: bus,
      topOwnerPersonId: top?.personId ?? null,
      topOwnerShare: top ? top.lines / humanTotal : null,
      topOwnerLastAuthoredAt: top
        ? ((subtreeRanges[index] as RangeMap).get(top.personId)?.last ?? null)
        : null,
      risk,
    };
  });

  const areaPersons: AreaPersonOwnership[] = [];
  for (const [index, area] of areas.entries()) {
    const total = totals[index] as Totals;
    for (const [personId, lines] of subtree[index] as LineMap) {
      const range = (subtreeRanges[index] as RangeMap).get(personId) as Range;
      areaPersons.push({
        areaId: area.id,
        personId,
        survivingLines: lines,
        survivingShare: shareOf(lines, total.lines),
        firstAuthoredAt: range.first,
        lastAuthoredAt: range.last,
      });
    }
  }
  const rootOwners = subtree[0] as LineMap;
  const persons: PersonOwnership[] = [...rootOwners]
    .map(([personId, lines]) => ({
      personId,
      survivingLines: lines,
      survivingShare: shareOf(lines, ownershipLinesTotal),
      modulesTopOwner: topOwnerCounts.get(personId)?.top ?? 0,
      modulesSoleKnowledge: topOwnerCounts.get(personId)?.sole ?? 0,
    }))
    .sort((a, b) => a.personId - b.personId);
  areaPersons.sort((a, b) => a.areaId - b.areaId || a.personId - b.personId);

  const weeklyRows: OwnershipResult['weekly'] = [];
  for (const personId of [...leaves.weekly.keys()].sort((a, b) => a - b)) {
    const weeks = leaves.weekly.get(personId) as ReadonlyMap<number, number>;
    for (const week of [...weeks.keys()].sort((a, b) => a - b)) {
      weeklyRows.push({ personId, week: weekKey(week), survivingLines: weeks.get(week) as number });
    }
  }
  return {
    persons,
    weekly: weeklyRows,
    areaPersons,
    areas: areaRows,
    survivingLinesAttributed: sumLines(rootOwners),
    modulesAtRisk,
  };
}
