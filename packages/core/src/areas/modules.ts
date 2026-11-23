import { getOrCreate } from '../util';
import { baseName, dirOf } from './tree';

/** A directory of the HEAD tree, as module detection sees it. */
export interface DirInfo {
  /** `''` for the root. */
  path: string;
  /** Names of manifest files directly in this directory (see `manifestNames`). */
  manifests: readonly string[];
  /**
   * The directory is vendored, generated or a test fixture (METRICS §8.2, `isTestFixtureDir`). Only
   * read for directories with a manifest.
   */
  isExcluded: boolean;
}

export type ModuleKind = 'root' | 'manifest' | 'top_level';

export interface ModuleInfo {
  path: string;
  kind: ModuleKind;
  /** Manifest file of a `manifest` module, e.g. `package.json`. */
  manifest: string | null;
}

export interface ModuleAssignment {
  /** Every module in path order; the root `(root)` module is always first. */
  modules: readonly ModuleInfo[];
  /** Path of the deepest module that contains the directory `dirPath` (or is it); `''` for none. */
  moduleOf(dirPath: string): string;
}

const MANIFEST_FILES: ReadonlySet<string> = new Set([
  'package.json',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'setup.py',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'mix.exs',
  'Gemfile',
  'composer.json',
  'pubspec.yaml',
]);

const MANIFEST_SUFFIXES = ['.csproj', '.gemspec'];

// METRICS §8.2 rule 2.
const CONTAINER_DIRS: ReadonlySet<string> = new Set([
  'src',
  'lib',
  'libs',
  'packages',
  'apps',
  'services',
  'cmd',
  'internal',
  'pkg',
  'modules',
  'crates',
  'plugins',
]);

const FIXTURE_SEGMENTS: ReadonlySet<string> = new Set(['fixtures', 'testdata', '__mocks__']);

/**
 * A directory inside a test-fixture tree. Only these test paths keep a manifest from making a
 * module: workspace packages named `tests`, `e2e` or `testing` are real modules.
 */
export function isTestFixtureDir(dirPath: string): boolean {
  return dirPath.split('/').some((segment) => FIXTURE_SEGMENTS.has(segment));
}

const MAX_MANIFEST_DEPTH = 4;
const MIN_MANIFEST_MODULES = 2;

/** Whether a file name is a workspace/package manifest (METRICS §8.2 rule 1). */
export function isManifestFile(fileName: string): boolean {
  return MANIFEST_FILES.has(fileName) || MANIFEST_SUFFIXES.some((s) => fileName.endsWith(s));
}

const depthOf = (path: string): number => (path === '' ? 0 : path.split('/').length);

function manifestModules(dirs: readonly DirInfo[]): ModuleInfo[] {
  return dirs
    .filter((dir) => {
      const depth = depthOf(dir.path);
      return (
        depth >= 1 && depth <= MAX_MANIFEST_DEPTH && dir.manifests.length > 0 && !dir.isExcluded
      );
    })
    .map((dir) => ({
      path: dir.path,
      kind: 'manifest' as const,
      manifest: [...dir.manifests].sort()[0] ?? null,
    }));
}

/** Depth-1 directories; container directories that have child directories give way to them. */
function topLevelModules(dirs: readonly DirInfo[]): ModuleInfo[] {
  const children = new Map<string, string[]>();
  for (const dir of dirs) {
    if (dir.path === '') continue;
    getOrCreate(children, dirOf(dir.path), () => []).push(dir.path);
  }
  const expand = (path: string): string[] => {
    const below = children.get(path) ?? [];
    return CONTAINER_DIRS.has(baseName(path)) && below.length > 0 ? below.flatMap(expand) : [path];
  };
  return (children.get('') ?? []).flatMap(expand).map((path) => ({
    path,
    kind: 'top_level' as const,
    manifest: null,
  }));
}

/**
 * Chooses the modules of a repository (METRICS §8.2): directories at depth 1-4 with a manifest
 * (when that yields at least two), else the top-level directories with container directories
 * (`src`, `packages`, ...) replaced by their children. Files outside every module belong to the
 * root module. A directory belongs to its deepest module.
 */
export function detectModules(dirs: readonly DirInfo[]): ModuleAssignment {
  const byManifest = manifestModules(dirs);
  const chosen = byManifest.length >= MIN_MANIFEST_MODULES ? byManifest : topLevelModules(dirs);
  const modules: ModuleInfo[] = [
    { path: '', kind: 'root', manifest: null },
    ...chosen.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  ];
  const paths = new Set(modules.map((module) => module.path));
  return {
    modules,
    moduleOf(dirPath) {
      for (let dir = dirPath; dir !== ''; dir = dirOf(dir)) {
        if (paths.has(dir)) return dir;
      }
      return '';
    },
  };
}
