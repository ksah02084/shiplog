import type { CommitOrder, Lineage } from '../areas/lineage';
import type { AreaTree } from '../areas/tree';
import { type ChurnEvent, createChurnTracker, type LineageChange } from '../churn';
import { COUNTED_CLASSES, OWNERSHIP_CLASSES } from '../classify';
import { isoWeekStartMs } from '../time';
import type { FileClass } from '../types';
import { getOrCreate } from '../util';
import type { CreditShare, PersonId } from './credits';
import type { RepoWeekly } from './repo-weekly';
import type { ActivityTracker } from './tenure';
import type { PersonWeekly } from './weekly';

/** Why changed lines are not counted (METRICS §3.3). */
export const EXCLUSION_REASONS = [
  'generated',
  'vendored',
  'lockfile',
  'binary',
  'sweep',
  'outlier',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/** Classes whose effective lines are split out (`lines_by_class`). */
export const LINE_CLASSES = ['source', 'test', 'docs', 'config'] as const;
export type LineClass = (typeof LINE_CLASSES)[number];

export interface AggregateFile {
  path: string;
  oldPath: string | null;
  /** Null for binary files. */
  additions: number | null;
  deletions: number | null;
  fileClass: FileClass;
  isOutlier: boolean;
}

export interface AggregateCommit {
  sha: string;
  order: CommitOrder;
  /** Epoch ms. */
  authoredAt: number;
  isSweep: boolean;
  /** The PR this commit was linked to (`commits.pr_number`). */
  prNumber: number | null;
  credits: readonly CreditShare[];
  files: readonly AggregateFile[];
}

export interface LineTotals {
  linesAddedEffective: number;
  linesDeletedEffective: number;
  linesAddedRaw: number;
  linesDeletedRaw: number;
  /** Added + deleted lines not counted, by reason. */
  linesExcluded: Record<ExclusionReason, number>;
  /** Effective added lines by class. */
  linesByClass: Record<LineClass, number>;
  /** Effective added lines of ownership classes (source + test). */
  linesAddedOwnership: number;
}

export interface PersonCommitStats extends LineTotals {
  commits: number;
  churnLinesSelf: number;
  churnLinesOthers: number;
  commitsReverted: number;
  filesTouched: number;
  modulesTouched: number;
}

export interface RepoCommitStats extends LineTotals {
  /** Commits with at least one non-bot credited person. */
  commits: number;
  firstCommitAt: number | null;
  lastCommitAt: number | null;
}

export interface AreaCommitStats {
  areaId: number;
  /** Commits with a non-bot credited person that touch a counted file in the subtree. */
  commits: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
  /** Non-bot persons with a credited counted change in the subtree. */
  contributors: number;
  firstActivityAt: number | null;
  lastActivityAt: number | null;
}

export interface AreaPersonCommitStats {
  areaId: number;
  personId: PersonId;
  commits: number;
  prsMerged: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
  firstAt: number;
  lastAt: number;
}

export interface AreaWeeklyRow {
  areaId: number;
  personId: PersonId;
  /** Monday of the ISO week, epoch ms; formatted when written, so rows share no strings. */
  week: number;
  commits: number;
  prsMerged: number;
  linesAddedEffective: number;
  linesDeletedEffective: number;
}

export interface CommitAggregates {
  persons: Map<PersonId, PersonCommitStats>;
  repo: RepoCommitStats;
  areas: AreaCommitStats[];
  areaPersons: AreaPersonCommitStats[];
  /** PRs with at least one reverted commit (METRICS §7.5). */
  revertedPrNumbers: Set<number>;
}

export interface CommitAggregatorContext {
  tree: AreaTree;
  /** Areas that get weekly rows (`weeklyAreaIds`); others only get totals. */
  weeklyAreaIds: ReadonlySet<number>;
  /** The module (area id) that owns a directory area. */
  moduleAreaOf: (areaId: number) => number;
  lineage: Lineage;
  isBot: (personId: PersonId) => boolean;
  /** Commits reverted by a later, un-reverted revert. */
  revertedShas: ReadonlySet<string>;
  weekly: PersonWeekly;
  /** Repository-level weekly series; the aggregator adds commits and non-bot lines. */
  repoWeekly: RepoWeekly;
  activity: ActivityTracker;
}

export interface CommitAggregator {
  /** Adds the next commit; commits must arrive in chronological order (`order` ascending). */
  add(commit: AggregateCommit): void;
  /**
   * Records a merged PR on every area it touches, for every credited person. May be called before
   * the commits: weekly rows of weeks not yet drained keep it.
   */
  recordPrMerged(pr: {
    areaIds: readonly number[];
    personIds: readonly PersonId[];
    at: number;
  }): void;
  /**
   * Removes and returns the finished per-area weekly rows of weeks before `beforeWeekMs`, or all
   * of them when it is null. Commits arrive in order, so earlier weeks never change again.
   */
  drainAreaWeekly(beforeWeekMs: number | null): AreaWeeklyRow[];
  finish(): CommitAggregates;
}

const emptyLineTotals = (): LineTotals => ({
  linesAddedEffective: 0,
  linesDeletedEffective: 0,
  linesAddedRaw: 0,
  linesDeletedRaw: 0,
  linesExcluded: { generated: 0, vendored: 0, lockfile: 0, binary: 0, sweep: 0, outlier: 0 },
  linesByClass: { source: 0, test: 0, docs: 0, config: 0 },
  linesAddedOwnership: 0,
});

interface PersonState {
  stats: PersonCommitStats;
  files: Set<number>;
  modules: Set<number>;
}

interface AreaState {
  stats: AreaCommitStats;
  persons: Map<PersonId, AreaPersonCommitStats>;
}

interface LineDelta {
  added: number;
  deleted: number;
}

const newAreaPerson = (areaId: number, personId: PersonId, at: number): AreaPersonCommitStats => ({
  areaId,
  personId,
  commits: 0,
  prsMerged: 0,
  linesAddedEffective: 0,
  linesDeletedEffective: 0,
  firstAt: at,
  lastAt: at,
});

/**
 * Reduces the commit stream into per-person, per-repo and per-area totals (METRICS §3). Commits
 * arrive oldest first; each is credited to its persons with `1/n` of its lines (§2.4). Lines of
 * non-counted classes, sweep commits and outliers are excluded and tallied by reason (§3.3); sweeps
 * still count as commits and activity. Rewrites inside the churn window (§3.5) and the weekly
 * rollup are produced on the way. Memory holds per-person and per-area maps and one week of
 * per-area rows, never the history.
 */
export function createCommitAggregator(ctx: CommitAggregatorContext): CommitAggregator {
  const persons = new Map<PersonId, PersonState>();
  const areas = new Map<number, AreaState>();
  const areaWeekly = new Map<number, Map<number, Map<PersonId, AreaWeeklyRow>>>();
  const fileIds = new Map<string, number>();
  const revertedPrNumbers = new Set<number>();
  const repo: RepoCommitStats = {
    ...emptyLineTotals(),
    commits: 0,
    firstCommitAt: null,
    lastCommitAt: null,
  };

  const personState = (personId: PersonId): PersonState => {
    let state = persons.get(personId);
    if (!state) {
      state = {
        stats: {
          ...emptyLineTotals(),
          commits: 0,
          churnLinesSelf: 0,
          churnLinesOthers: 0,
          commitsReverted: 0,
          filesTouched: 0,
          modulesTouched: 0,
        },
        files: new Set(),
        modules: new Set(),
      };
      persons.set(personId, state);
    }
    return state;
  };
  const areaState = (areaId: number): AreaState => {
    let state = areas.get(areaId);
    if (!state) {
      state = {
        stats: {
          areaId,
          commits: 0,
          linesAddedEffective: 0,
          linesDeletedEffective: 0,
          contributors: 0,
          firstActivityAt: null,
          lastActivityAt: null,
        },
        persons: new Map(),
      };
      areas.set(areaId, state);
    }
    return state;
  };
  const areaPerson = (areaId: number, personId: PersonId, at: number): AreaPersonCommitStats => {
    const state = areaState(areaId);
    let stats = state.persons.get(personId);
    if (!stats) {
      stats = newAreaPerson(areaId, personId, at);
      state.persons.set(personId, stats);
    }
    return stats;
  };
  const weeklyRow = (weekMs: number, areaId: number, personId: PersonId): AreaWeeklyRow => {
    const byArea = getOrCreate(
      areaWeekly,
      weekMs,
      () => new Map<number, Map<PersonId, AreaWeeklyRow>>(),
    );
    const byPerson = getOrCreate(byArea, areaId, () => new Map<PersonId, AreaWeeklyRow>());
    return getOrCreate(byPerson, personId, () => ({
      areaId,
      personId,
      week: weekMs,
      commits: 0,
      prsMerged: 0,
      linesAddedEffective: 0,
      linesDeletedEffective: 0,
    }));
  };

  const churn = createChurnTracker((event: ChurnEvent) => {
    const stats = personState(event.personId).stats;
    stats.churnLinesSelf += event.self;
    stats.churnLinesOthers += event.others;
    ctx.weekly.add(event.personId, event.chunkAt, 'churnLines', event.self + event.others);
  });

  const addLines = (target: LineTotals, sums: LineTotals, weight: number): void => {
    target.linesAddedEffective += sums.linesAddedEffective * weight;
    target.linesDeletedEffective += sums.linesDeletedEffective * weight;
    target.linesAddedRaw += sums.linesAddedRaw * weight;
    target.linesDeletedRaw += sums.linesDeletedRaw * weight;
    target.linesAddedOwnership += sums.linesAddedOwnership * weight;
    for (const reason of EXCLUSION_REASONS) {
      target.linesExcluded[reason] += sums.linesExcluded[reason] * weight;
    }
    for (const fileClass of LINE_CLASSES) {
      target.linesByClass[fileClass] += sums.linesByClass[fileClass] * weight;
    }
  };

  return {
    add(commit) {
      const sums = emptyLineTotals();
      const areaLines = new Map<number, LineDelta>();
      const touchedFiles = new Set<number>();
      const touchedModules = new Set<number>();

      for (const file of commit.files) {
        const added = file.additions ?? 0;
        const deleted = file.deletions ?? 0;
        sums.linesAddedRaw += added;
        sums.linesDeletedRaw += deleted;
        const isCounted = COUNTED_CLASSES.has(file.fileClass);
        const reason: ExclusionReason | null = !isCounted
          ? (file.fileClass as ExclusionReason)
          : commit.isSweep
            ? 'sweep'
            : file.isOutlier
              ? 'outlier'
              : null;
        if (reason !== null) sums.linesExcluded[reason] += added + deleted;
        else {
          sums.linesAddedEffective += added;
          sums.linesDeletedEffective += deleted;
          sums.linesByClass[file.fileClass as LineClass] += added;
          if (OWNERSHIP_CLASSES.has(file.fileClass)) sums.linesAddedOwnership += added;
        }
        if (!isCounted) continue;

        const key = ctx.lineage.terminal(file.path, commit.order);
        const areaId = ctx.tree.deepestAreaId(key);
        const delta = areaLines.get(areaId) ?? { added: 0, deleted: 0 };
        if (reason === null) {
          delta.added += added;
          delta.deleted += deleted;
        }
        areaLines.set(areaId, delta);
        if (commit.isSweep) continue;
        touchedFiles.add(getOrCreate(fileIds, key, () => fileIds.size));
        touchedModules.add(ctx.moduleAreaOf(areaId));
        if (reason === null) {
          const change: LineageChange = {
            key,
            at: commit.authoredAt,
            additions: added,
            deletions: deleted,
            credits: commit.credits,
          };
          churn.apply(change);
        }
      }

      // Each area of the subtree sees the lines of every file below it.
      const subtree = new Map<number, LineDelta>();
      for (const [areaId, delta] of areaLines) {
        for (const id of ctx.tree.chainOf(areaId)) {
          const total = subtree.get(id) ?? { added: 0, deleted: 0 };
          total.added += delta.added;
          total.deleted += delta.deleted;
          subtree.set(id, total);
        }
      }

      const week = isoWeekStartMs(commit.authoredAt);
      const hasHuman = commit.credits.some((credit) => !ctx.isBot(credit.personId));
      addLines(repo, sums, 1);
      if (hasHuman) {
        repo.commits += 1;
        repo.firstCommitAt = Math.min(repo.firstCommitAt ?? commit.authoredAt, commit.authoredAt);
        repo.lastCommitAt = Math.max(repo.lastCommitAt ?? commit.authoredAt, commit.authoredAt);
        ctx.repoWeekly.add(commit.authoredAt, 'commits', 1);
      }
      // Headline series leave bots out: only the non-bot share of the commit's lines counts.
      for (const { personId, share } of commit.credits) {
        if (ctx.isBot(personId)) continue;
        ctx.repoWeekly.add(
          commit.authoredAt,
          'linesAddedEffective',
          sums.linesAddedEffective * share,
        );
        ctx.repoWeekly.add(
          commit.authoredAt,
          'linesDeletedEffective',
          sums.linesDeletedEffective * share,
        );
      }
      const isReverted = ctx.revertedShas.has(commit.sha);
      if (isReverted && commit.prNumber !== null) revertedPrNumbers.add(commit.prNumber);

      for (const { personId, share } of commit.credits) {
        const state = personState(personId);
        state.stats.commits += 1;
        if (isReverted) state.stats.commitsReverted += 1;
        addLines(state.stats, sums, share);
        for (const id of touchedFiles) state.files.add(id);
        for (const id of touchedModules) state.modules.add(id);
        ctx.weekly.add(personId, commit.authoredAt, 'commits', 1);
        ctx.weekly.add(
          personId,
          commit.authoredAt,
          'linesAddedEffective',
          sums.linesAddedEffective * share,
        );
        ctx.weekly.add(
          personId,
          commit.authoredAt,
          'linesDeletedEffective',
          sums.linesDeletedEffective * share,
        );
        ctx.weekly.add(
          personId,
          commit.authoredAt,
          'linesAddedOwnership',
          sums.linesAddedOwnership * share,
        );
        ctx.activity.record(personId, commit.authoredAt);
      }

      for (const [areaId, delta] of subtree) {
        const state = areaState(areaId);
        state.stats.linesAddedEffective += delta.added;
        state.stats.linesDeletedEffective += delta.deleted;
        if (hasHuman) {
          state.stats.commits += 1;
          state.stats.firstActivityAt = Math.min(
            state.stats.firstActivityAt ?? commit.authoredAt,
            commit.authoredAt,
          );
          state.stats.lastActivityAt = Math.max(
            state.stats.lastActivityAt ?? commit.authoredAt,
            commit.authoredAt,
          );
        }
        for (const { personId, share } of commit.credits) {
          const stats = areaPerson(areaId, personId, commit.authoredAt);
          stats.commits += 1;
          stats.linesAddedEffective += delta.added * share;
          stats.linesDeletedEffective += delta.deleted * share;
          stats.firstAt = Math.min(stats.firstAt, commit.authoredAt);
          stats.lastAt = Math.max(stats.lastAt, commit.authoredAt);
          if (!ctx.weeklyAreaIds.has(areaId)) continue;
          const row = weeklyRow(week, areaId, personId);
          row.commits += 1;
          row.linesAddedEffective += delta.added * share;
          row.linesDeletedEffective += delta.deleted * share;
        }
      }
    },

    recordPrMerged(pr) {
      for (const areaId of pr.areaIds) {
        for (const personId of pr.personIds) {
          const stats = areaPerson(areaId, personId, pr.at);
          stats.prsMerged += 1;
          stats.firstAt = Math.min(stats.firstAt, pr.at);
          stats.lastAt = Math.max(stats.lastAt, pr.at);
          if (ctx.weeklyAreaIds.has(areaId)) {
            weeklyRow(isoWeekStartMs(pr.at), areaId, personId).prsMerged += 1;
          }
        }
      }
    },

    drainAreaWeekly(beforeWeekMs) {
      const rows: AreaWeeklyRow[] = [];
      for (const weekMs of [...areaWeekly.keys()].sort((a, b) => a - b)) {
        if (beforeWeekMs !== null && weekMs >= beforeWeekMs) break;
        const byArea = areaWeekly.get(weekMs) as Map<number, Map<PersonId, AreaWeeklyRow>>;
        for (const areaId of [...byArea.keys()].sort((a, b) => a - b)) {
          const byPerson = byArea.get(areaId) as Map<PersonId, AreaWeeklyRow>;
          for (const personId of [...byPerson.keys()].sort((a, b) => a - b)) {
            rows.push(byPerson.get(personId) as AreaWeeklyRow);
          }
        }
        areaWeekly.delete(weekMs);
      }
      return rows;
    },

    finish() {
      const personStats = new Map<PersonId, PersonCommitStats>();
      for (const [personId, state] of persons) {
        state.stats.filesTouched = state.files.size;
        state.stats.modulesTouched = state.modules.size;
        personStats.set(personId, state.stats);
      }
      const areaStats: AreaCommitStats[] = [];
      const areaPersons: AreaPersonCommitStats[] = [];
      for (const areaId of [...areas.keys()].sort((a, b) => a - b)) {
        const state = areas.get(areaId) as AreaState;
        const people = [...state.persons.keys()].sort((a, b) => a - b);
        state.stats.contributors = people.filter(
          (personId) => !ctx.isBot(personId) && (state.persons.get(personId)?.commits ?? 0) > 0,
        ).length;
        areaStats.push(state.stats);
        for (const personId of people)
          areaPersons.push(state.persons.get(personId) as AreaPersonCommitStats);
      }
      return { persons: personStats, repo, areas: areaStats, areaPersons, revertedPrNumbers };
    },
  };
}
