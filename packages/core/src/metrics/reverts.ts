/** `revert` is a later commit whose message says `This reverts commit <target>`. */
export interface RevertEdge {
  revert: string;
  target: string;
}

/**
 * Commits that count as reverted (METRICS §7.5): a commit is reverted when a revert of it exists
 * that is not itself reverted. Edges must already be limited to reverts made after their target,
 * which keeps revert chains acyclic.
 */
export function computeRevertedShas(edges: readonly RevertEdge[]): Set<string> {
  const revertsOf = new Map<string, string[]>();
  for (const { revert, target } of edges) {
    const list = revertsOf.get(target);
    if (list) list.push(revert);
    else revertsOf.set(target, [revert]);
  }
  const memo = new Map<string, boolean>();
  const isReverted = (sha: string, seen: Set<string>): boolean => {
    const known = memo.get(sha);
    if (known !== undefined) return known;
    if (seen.has(sha)) return false;
    seen.add(sha);
    const result = (revertsOf.get(sha) ?? []).some((revert) => !isReverted(revert, seen));
    seen.delete(sha);
    memo.set(sha, result);
    return result;
  };
  return new Set([...revertsOf.keys()].filter((sha) => isReverted(sha, new Set())));
}
