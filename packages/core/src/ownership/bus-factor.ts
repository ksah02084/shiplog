import type { PersonId } from '../metrics/credits';

/** A module is orphaned when its top owners have been inactive for longer than this (METRICS §7.2). */
export const ORPHANED_AFTER_DAYS = 180;
/** Smaller modules are never `single_owner` (METRICS §7.2). */
export const SINGLE_OWNER_MIN_LINES = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
// Surviving lines are sums of fractions (1/n per co-author), so "at least half" tolerates rounding.
const EPSILON = 1e-9;

export type AreaRisk = 'none' | 'single_owner' | 'orphaned';

export interface OwnerLines {
  personId: PersonId;
  lines: number;
}

/**
 * Owners with lines, most lines first; ties go to the lower person id so the order is stable.
 * Callers pass humans only: bots never count towards bus factor or top owner (METRICS §2.3).
 */
export function rankOwners(owners: Iterable<OwnerLines>): OwnerLines[] {
  return [...owners]
    .filter((owner) => owner.lines > 0)
    .sort((a, b) => b.lines - a.lines || a.personId - b.personId);
}

/**
 * Bus factor of a module (METRICS §7.2): the smallest number of owners whose surviving lines add
 * up to at least half of all attributed lines. `ranked` comes from `rankOwners`; null when nobody
 * owns a line.
 */
export function busFactor(ranked: readonly OwnerLines[]): number | null {
  const total = ranked.reduce((sum, owner) => sum + owner.lines, 0);
  if (total <= 0) return null;
  let covered = 0;
  for (const [index, owner] of ranked.entries()) {
    covered += owner.lines;
    if (covered >= total / 2 - EPSILON * total) return index + 1;
  }
  return ranked.length;
}

export interface ModuleRiskInput {
  busFactor: number | null;
  /** All source and test lines of the module at HEAD, attributed or not. */
  ownershipLines: number;
  /** Last contribution (epoch ms) of each of the top `busFactor` owners; null when unknown. */
  topOwnersLastActiveAt: readonly (number | null)[];
}

/**
 * Knowledge risk of a module (METRICS §7.2): `orphaned` when every top owner has been inactive for
 * more than 180 days before `asOf`, else `single_owner` when one person holds half of the
 * knowledge in a module of at least 200 lines, else `none`. An owner with no known activity is
 * not assumed to be gone.
 */
export function riskFor(module: ModuleRiskInput, asOf: Date): AreaRisk {
  if (module.busFactor === null) return 'none';
  const cutoff = asOf.getTime() - ORPHANED_AFTER_DAYS * DAY_MS;
  const owners = module.topOwnersLastActiveAt;
  if (owners.length > 0 && owners.every((at) => at !== null && at < cutoff)) return 'orphaned';
  if (module.busFactor === 1 && module.ownershipLines >= SINGLE_OWNER_MIN_LINES) {
    return 'single_owner';
  }
  return 'none';
}
