import {
  type AreaTree,
  baseName,
  buildAreaTree,
  classifyPath,
  type DirInfo,
  detectModules,
  dirOf,
  type FileClass,
  type GitAttributes,
  getOrCreate,
  type HeadFile,
  isManifestFile,
  isTestFixtureDir,
  type ModuleAssignment,
  moduleAreaIds,
  parseGitattributes,
} from '@shiplog/core';
import { getBlobStats } from '@shiplog/db/worker';
import { lsTree, readFileAtHead } from '@shiplog/git';
import type { WorkerDeps } from '../deps';
import { isInspectedPath, readHeadBlobFacts } from './head-blobs';

const INT4_MAX = 2_147_483_647;
const BLOB_LOOKUP_BATCH = 5000;
// Manifests in these classes do not make a module; neither do those in test-fixture trees
// (METRICS §8.2 rule 1). Workspace packages named `tests`, `e2e` or `testing` do.
const NON_MODULE_CLASSES: ReadonlySet<FileClass> = new Set(['vendored', 'generated']);

export interface HeadFileInfo extends HeadFile {
  blobSha: string;
  byteSize: number;
}

export interface HeadSnapshot {
  files: HeadFileInfo[];
  /** Classifies a path the way the history scan did (HEAD `.gitattributes`, generated markers). */
  classOf(path: string): FileClass;
  tree: AreaTree;
  modules: ModuleAssignment;
  /** For each area id, the area id of its module. */
  moduleAreaOf: readonly number[];
}

/**
 * The tree at HEAD (METRICS §8): every file with its class and line count, the directory areas,
 * and the modules. Classification uses HEAD `.gitattributes` and the generated-code and binary
 * facts of `blob_stats`, which `scanning_history` wrote and this refreshes through the blob cache
 * (no blob is read twice). Lines are only known for files that were inspected, i.e. whose path
 * class counts; other files have 0 lines.
 */
export async function readHeadSnapshot(
  deps: Pick<WorkerDeps, 'db' | 'git'>,
  input: {
    repoId: number;
    repoName: string;
    repoDir: string;
    headSha: string;
    signal: AbortSignal;
    onProgress?: (inspected: number) => Promise<void>;
  },
): Promise<HeadSnapshot> {
  const { db, git } = deps;
  const { signal } = input;
  const attributeText = await readFileAtHead(git, input.repoDir, '.gitattributes', { signal });
  const attributes: GitAttributes = parseGitattributes(attributeText ?? '');
  const blobFacts = await readHeadBlobFacts(deps, {
    repoId: input.repoId,
    repoDir: input.repoDir,
    headSha: input.headSha,
    attributes,
    signal,
    onProgress: input.onProgress,
  });
  const classOf = (path: string, isBinary = false): FileClass =>
    classifyPath(path, { attributes, generatedPaths: blobFacts.generatedPaths, isBinary });

  const entries = [];
  for await (const entry of lsTree(git, input.repoDir, input.headSha, { signal })) {
    entries.push(entry);
  }
  const stats = new Map<string, number | null>();
  for (let from = 0; from < entries.length; from += BLOB_LOOKUP_BATCH) {
    const batch = entries.slice(from, from + BLOB_LOOKUP_BATCH).map((entry) => entry.blobSha);
    for (const [sha, blob] of await getBlobStats(db, input.repoId, batch)) {
      stats.set(sha, blob.lineCount);
    }
  }
  // Only the files `readHeadBlobFacts` inspected have lines. A blob can have a cached row from
  // an earlier HEAD (the file was counted then, a `.gitattributes` change made it vendored now),
  // which must not leak into the snapshot: the result depends on HEAD alone, not on cache history.
  const files: HeadFileInfo[] = entries.map((entry) => ({
    path: entry.path,
    blobSha: entry.blobSha,
    byteSize: Math.min(entry.size, INT4_MAX),
    fileClass: classOf(entry.path, blobFacts.binaryPaths.has(entry.path)),
    lineCount: isInspectedPath(entry.path, attributes) ? (stats.get(entry.blobSha) ?? 0) : 0,
  }));

  const tree = buildAreaTree(
    files.map((file) => file.path),
    input.repoName,
  );
  const manifests = new Map<string, string[]>();
  for (const file of files) {
    const name = baseName(file.path);
    if (!isManifestFile(name)) continue;
    const dir = dirOf(file.path);
    getOrCreate(manifests, dir, () => []).push(name);
  }
  const dirs: DirInfo[] = tree.areas.map((area) => {
    const names = manifests.get(area.path) ?? [];
    const probe = names[0];
    return {
      path: area.path,
      manifests: names,
      isExcluded:
        probe !== undefined &&
        (NON_MODULE_CLASSES.has(classOf(`${area.path}/${probe}`)) || isTestFixtureDir(area.path)),
    };
  });
  const modules = detectModules(dirs);
  return {
    files,
    classOf: (path) => classOf(path),
    tree,
    modules,
    moduleAreaOf: moduleAreaIds(tree, modules),
  };
}
