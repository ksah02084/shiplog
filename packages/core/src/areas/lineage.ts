/** Position of a commit in the chronological order (`authored_at`, then sha); larger = newer. */
export type CommitOrder = number;

/** A rename seen in the history: at commit `order`, `oldPath` became `newPath`. */
export interface RenameEvent {
  oldPath: string;
  newPath: string;
  order: CommitOrder;
}

export interface Lineage {
  /**
   * The HEAD path that the file at `path`, as of commit `at`, has become by following renames; null
   * when it no longer exists at HEAD (deleted).
   */
  (path: string, at: CommitOrder): string | null;
  /**
   * The last path of the file's life after following renames: the HEAD path, or for a deleted file
   * its final historical path. Stable key for "the same file" across renames (METRICS §8.3).
   */
  terminal(path: string, at: CommitOrder): string;
}

/**
 * Follows renames forward in time (METRICS §8.3, equivalent to mapping newest to oldest): the file
 * known as `path` at commit `at` is renamed at the first event of that path after `at`, and so on
 * until no later rename exists. Copies do not transfer lineage; callers pass renames only.
 */
export function buildLineage(
  renames: Iterable<RenameEvent>,
  headPaths: ReadonlySet<string>,
): Lineage {
  const byOldPath = new Map<string, RenameEvent[]>();
  for (const event of renames) {
    const list = byOldPath.get(event.oldPath);
    if (list) list.push(event);
    else byOldPath.set(event.oldPath, [event]);
  }
  for (const list of byOldPath.values()) list.sort((a, b) => a.order - b.order);

  const terminal = (path: string, at: CommitOrder): string => {
    let current = path;
    let order = at;
    for (;;) {
      const next = byOldPath.get(current)?.find((event) => event.order > order);
      if (!next) return current;
      current = next.newPath;
      order = next.order;
    }
  };
  const resolve = (path: string, at: CommitOrder): string | null => {
    const last = terminal(path, at);
    return headPaths.has(last) ? last : null;
  };
  return Object.assign(resolve, { terminal });
}
