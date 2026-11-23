import { sanitizeGitName } from './sanitize';

export interface DisplayNameInput {
  /** GitHub profile name, when known. */
  name?: string | null;
  /** Confirmed GitHub login, when known. */
  login?: string | null;
  /** Git names with their commit counts, one entry per alias. */
  gitNames: readonly { name: string; commitCount: number }[];
}

const UNKNOWN_NAME = 'Unknown';

/** The git name with the most commits; ties go to the lexicographically smallest. */
export function mostFrequentName(
  gitNames: readonly { name: string; commitCount: number }[],
): string | null {
  const totals = new Map<string, number>();
  for (const { name, commitCount } of gitNames) {
    const clean = sanitizeGitName(name);
    if (clean) totals.set(clean, (totals.get(clean) ?? 0) + commitCount);
  }
  let best: string | null = null;
  let bestCount = -1;
  for (const [name, count] of totals) {
    if (count > bestCount || (count === bestCount && best !== null && name < best)) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

/** GitHub name, else GitHub login, else the most frequent git name (DATA_MODEL §3 `people`). */
export function displayNameFor(input: DisplayNameInput): string {
  return (
    sanitizeGitName(input.name ?? '') ||
    input.login?.trim() ||
    mostFrequentName(input.gitNames) ||
    UNKNOWN_NAME
  );
}
