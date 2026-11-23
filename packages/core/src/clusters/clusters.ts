import { kindOfLabel } from '../metrics/pr-kind';
import type { PrKind } from '../types';
import { getOrCreate } from '../util';

/** A credited merged PR as feature clustering sees it. */
export interface ClusterPr {
  number: number;
  kind: PrKind;
  mergedAt: number;
  /** Conventional Commit scope of the title. */
  scope: string | null;
  /** Lowercased labels in the order GitHub lists them. */
  labels: readonly string[];
  /** Primary module of the PR (`run_prs.primary_area_id`); the root module (0) without files. */
  moduleAreaId: number;
}

export interface FeatureCluster {
  /** `<primary module path>|<scope or '*'>`; `|~` for the "other work" bucket of a module. */
  key: string;
  areaId: number;
  name: string;
  nameSource: 'fallback';
  prNumbers: number[];
  kindCounts: Record<string, number>;
  firstMergedAt: number;
  lastMergedAt: number;
}

export const MAX_CLUSTERS_PER_SUBJECT = 12;
const MIN_CLUSTER_PRS = 2;
const NO_SCOPE = '*';
const OTHER_WORK = '~';

/** Scope of a PR: its title scope, else the first label that is not a kind label (METRICS §8.5). */
export function scopeOf(pr: Pick<ClusterPr, 'scope' | 'labels'>): string | null {
  if (pr.scope) return pr.scope;
  return pr.labels.find((label) => kindOfLabel(label) === null) ?? null;
}

interface Group {
  moduleAreaId: number;
  scope: string | null;
  prs: ClusterPr[];
}

/** Number of PRs per kind; only kinds that occur are present. */
export function kindCountsOf(prs: readonly { kind: PrKind }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const pr of prs) counts[pr.kind] = (counts[pr.kind] ?? 0) + 1;
  return counts;
}

function toCluster(
  group: Group,
  isOther: boolean,
  modules: ReadonlyMap<number, { path: string; name: string }>,
): FeatureCluster {
  const module = modules.get(group.moduleAreaId) ?? { path: '', name: '' };
  const kindCounts = kindCountsOf(group.prs);
  const mergedAt = group.prs.map((pr) => pr.mergedAt);
  const name = isOther
    ? `Other work in ${module.name}`
    : group.scope
      ? `${module.name} · ${group.scope}`
      : module.name;
  return {
    key: `${module.path}|${isOther ? OTHER_WORK : (group.scope ?? NO_SCOPE)}`,
    areaId: group.moduleAreaId,
    name,
    nameSource: 'fallback',
    prNumbers: group.prs.map((pr) => pr.number).sort((a, b) => a - b),
    kindCounts,
    firstMergedAt: Math.min(...mergedAt),
    lastMergedAt: Math.max(...mergedAt),
  };
}

/**
 * Deterministic feature clusters of one subject's credited merged PRs (METRICS §8.5). PRs group by
 * (primary module, scope); a group needs at least two PRs to be a cluster, and the singletons of
 * a module are pooled into one "Other work in <module>" bucket. Fallback names are
 * `<module name> · <scope>`. Ordered by PR count, then most recent merge, then key; at most
 * `MAX_CLUSTERS_PER_SUBJECT` are kept. `modules` maps a module's area id to its path and name.
 */
export function buildFeatureClusters(
  prs: readonly ClusterPr[],
  modules: ReadonlyMap<number, { path: string; name: string }>,
): FeatureCluster[] {
  const groups = new Map<string, Group>();
  for (const pr of prs) {
    const scope = scopeOf(pr);
    const id = `${pr.moduleAreaId}\u0000${scope ?? ''}`;
    const group = groups.get(id) ?? { moduleAreaId: pr.moduleAreaId, scope, prs: [] };
    group.prs.push(pr);
    groups.set(id, group);
  }
  const clusters: FeatureCluster[] = [];
  const leftovers = new Map<number, Group>();
  for (const group of groups.values()) {
    if (group.prs.length >= MIN_CLUSTER_PRS) {
      clusters.push(toCluster(group, false, modules));
      continue;
    }
    const pool = leftovers.get(group.moduleAreaId) ?? {
      moduleAreaId: group.moduleAreaId,
      scope: null,
      prs: [],
    };
    for (const pr of group.prs) pool.prs.push(pr);
    leftovers.set(group.moduleAreaId, pool);
  }
  for (const pool of leftovers.values()) clusters.push(toCluster(pool, true, modules));
  return clusters
    .sort(
      (a, b) =>
        b.prNumbers.length - a.prNumbers.length ||
        b.lastMergedAt - a.lastMergedAt ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    )
    .slice(0, MAX_CLUSTERS_PER_SUBJECT);
}

/** A merged PR with its credited persons. */
export interface CreditedClusterPr extends ClusterPr {
  credits: readonly number[];
}

export interface FeatureClusterRow extends FeatureCluster {
  id: number;
  /** Null for repo-level clusters. */
  personId: number | null;
}

/**
 * Clusters for the repository (merged PRs with at least one non-bot credit) and for every non-bot
 * person (their credited merged PRs). Ids follow the output order: repository first, then people
 * by id (METRICS §8.5).
 */
export function buildAllFeatureClusters(
  prs: readonly CreditedClusterPr[],
  modules: ReadonlyMap<number, { path: string; name: string }>,
  isBot: (personId: number) => boolean,
): FeatureClusterRow[] {
  const byPerson = new Map<number, ClusterPr[]>();
  const repoPrs: ClusterPr[] = [];
  for (const pr of prs) {
    const humans = pr.credits.filter((personId) => !isBot(personId));
    if (humans.length > 0) repoPrs.push(pr);
    for (const personId of humans) getOrCreate(byPerson, personId, () => []).push(pr);
  }
  const rows: FeatureClusterRow[] = [];
  const add = (personId: number | null, subjectPrs: readonly ClusterPr[]) => {
    for (const cluster of buildFeatureClusters(subjectPrs, modules)) {
      rows.push({ ...cluster, id: rows.length, personId });
    }
  };
  add(null, repoPrs);
  for (const personId of [...byPerson.keys()].sort((a, b) => a - b)) {
    add(personId, byPerson.get(personId) ?? []);
  }
  return rows;
}
