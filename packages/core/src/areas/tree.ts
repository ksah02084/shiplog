/** One directory of the HEAD tree (METRICS §8.1). */
export interface AreaNode {
  /** Index in path sort order; the root is 0. */
  id: number;
  /** No leading or trailing slash; the root is `''`. */
  path: string;
  parentId: number | null;
  /** Root = 0. */
  depth: number;
  /** Last path segment; the root carries the repository name. */
  name: string;
}

export interface AreaTree {
  /** Every directory that holds at least one file, in id order. */
  areas: readonly AreaNode[];
  /** Id of an existing directory, or undefined. */
  idOfDir(dirPath: string): number | undefined;
  /**
   * Id of the deepest directory of the tree that contains `filePath`: its own directory when that
   * exists at HEAD, else the nearest existing ancestor, else the root (METRICS §8.3: deleted files
   * belong to the deepest HEAD directory that is a prefix of their path).
   */
  deepestAreaId(filePath: string): number;
  /** The area itself, then its parents up to the root (id 0). */
  chainOf(areaId: number): readonly number[];
}

/** Directory part of a file path; `''` for a file in the repository root. */
export function dirOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** Final segment of a path. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Builds the area tree from the files that exist at HEAD: every directory that contains a file,
 * directly or in a subtree, is an area; ids follow path sort order so a parent always has a lower
 * id than its children (METRICS §8.1, DATA_MODEL `run_areas`).
 */
export function buildAreaTree(filePaths: Iterable<string>, repoName: string): AreaTree {
  const dirs = new Set<string>(['']);
  for (const filePath of filePaths) {
    for (let dir = dirOf(filePath); dir !== '' && !dirs.has(dir); dir = dirOf(dir)) dirs.add(dir);
  }
  const sorted = [...dirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const idByPath = new Map(sorted.map((path, id) => [path, id]));
  const areas: AreaNode[] = sorted.map((path, id) => ({
    id,
    path,
    parentId: path === '' ? null : (idByPath.get(dirOf(path)) ?? 0),
    depth: path === '' ? 0 : path.split('/').length,
    name: path === '' ? repoName : baseName(path),
  }));
  const chains = areas.map((area) => {
    const chain = [area.id];
    for (let parent = area.parentId; parent !== null; parent = areas[parent]?.parentId ?? null) {
      chain.push(parent);
    }
    return chain;
  });
  return {
    areas,
    idOfDir: (dirPath) => idByPath.get(dirPath),
    deepestAreaId(filePath) {
      for (let dir = dirOf(filePath); dir !== ''; dir = dirOf(dir)) {
        const id = idByPath.get(dir);
        if (id !== undefined) return id;
      }
      return 0;
    },
    chainOf: (areaId) => chains[areaId] ?? [0],
  };
}
