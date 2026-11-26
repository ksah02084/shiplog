import { STAGE_NAMES, type StageName } from '../queue';
import { aggregating } from '../stages/aggregating';
import { analyzingOwnership } from '../stages/analyzing-ownership';
import { cloning } from '../stages/cloning';
import { fetchingGithub } from '../stages/fetching-github';
import { resolvingIdentities } from '../stages/resolving-identities';
import { scanningHistory } from '../stages/scanning-history';
import { summarizing } from '../stages/summarizing';
import type { StageFn } from './types';

/** Stages in execution order (ARCHITECTURE §4.2). */
export const STAGE_ORDER: readonly StageName[] = STAGE_NAMES;

export const STAGE_FNS: Readonly<Record<StageName, StageFn>> = {
  cloning,
  scanning_history: scanningHistory,
  resolving_identities: resolvingIdentities,
  fetching_github: fetchingGithub,
  aggregating,
  analyzing_ownership: analyzingOwnership,
  summarizing,
};

/** The stage after `stage`, or null after the last one. */
export function nextStage(stage: StageName): StageName | null {
  return STAGE_ORDER[STAGE_ORDER.indexOf(stage) + 1] ?? null;
}
