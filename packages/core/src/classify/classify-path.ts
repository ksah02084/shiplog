import type { FileClass } from '../types';
import { type AttributeValues, attributesFor, type GitAttributes } from './gitattributes';

/**
 * Bump when any rule below changes (METRICS §2.5). Rules may only read what is stored for a commit
 * (path, numstat, stored subject) plus the HEAD context (`.gitattributes`, generated-marker and
 * binary paths, `.git-blame-ignore-revs`): incremental refresh reclassifies stored facts in place
 * from exactly those inputs (ADR 0013). A rule that needs anything else must force a full scan.
 */
export const CLASSIFIER_VERSION = 1;

/** Classes included in effective line counts. */
export const COUNTED_CLASSES: ReadonlySet<FileClass> = new Set([
  'source',
  'test',
  'docs',
  'config',
]);
/** Classes included in ownership (blame) metrics. */
export const OWNERSHIP_CLASSES: ReadonlySet<FileClass> = new Set(['source', 'test']);

export interface ClassifyContext {
  attributes: GitAttributes;
  /** Paths whose HEAD blob carries a generated marker (METRICS §2.5 rule 4). */
  generatedPaths: ReadonlySet<string>;
  /** True when numstat reported `-\t-` or the HEAD blob has a NUL byte. */
  isBinary?: boolean;
}

interface PathParts {
  name: string;
  /** Directory segments wrapped in slashes, e.g. `/src/lib/`, so a segment is found with `includes`. */
  dirs: string;
  dirList: readonly string[];
}

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'pdm.lock',
  'composer.lock',
  'go.sum',
  'mix.lock',
  'pubspec.lock',
  'Podfile.lock',
  'Package.resolved',
  'packages.lock.json',
  'gradle.lockfile',
  'flake.lock',
  'conan.lock',
]);

const VENDORED_DIRS = [
  'node_modules',
  'vendor',
  'vendors',
  'third_party',
  'third-party',
  'thirdparty',
  'external',
  'bower_components',
  'Pods',
  'Carthage',
  '.yarn/releases',
  '.yarn/plugins',
];
const VENDORED_NAME_RE = /(?:\.min\.(?:js|css)|-min\.js)$/;

const GENERATED_DIRS = [
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '__generated__',
  'generated',
  'gen',
  '__snapshots__',
];
const GENERATED_NAME_RE =
  /(?:\.pb\.go|_pb2\.py|_pb2_grpc\.py|\.pb\.cc|\.pb\.h|\.g\.dart|\.freezed\.dart|\.designer\.cs|\.map|\.snap)$|\.(?:generated|gen)\./;

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'bmp',
  'ico',
  'webp',
  'avif',
  'tif',
  'tiff',
  'heic',
  'psd',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'aac',
  'm4a',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'pdf',
  'wasm',
  'jar',
  'class',
  'so',
  'dll',
  'exe',
  'bin',
  'parquet',
  'avro',
  'sqlite',
  'db',
  'npy',
  'onnx',
  'pt',
  'h5',
  'svg',
  'csv',
  'tsv',
]);

const TEST_DIRS = [
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'e2e',
  'testing',
  'testdata',
  'fixtures',
  '__mocks__',
];
const TEST_NAME_RE =
  /(?:\.(?:test|spec)\.|_test\.go$|^test_.*\.py$|_test\.py$|Tests?\.java$|Test\.kt$|Tests\.cs$|_spec\.rb$)/;

const DOC_DIRS = ['docs', 'doc', 'documentation'];
const DOC_EXT_RE = /\.(?:md|mdx|rst|adoc|txt)$/;
const DOC_NAME_RE = /^(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)/i;
/** `.txt` build inputs that are config, not prose (METRICS §2.5 rule 7). */
const TXT_CONFIG_NAMES = new Set(['CMakeLists.txt', 'requirements.txt']);

const CONFIG_NAME_RE =
  /(?:\.(?:json|jsonc|ya?ml|toml|ini|cfg|conf|properties|xml|gradle|csproj|sln|tf|nix)$|\.gradle\.kts$|\.env\.example$|^Dockerfile|^docker-compose|^Makefile$|^go\.mod$|^CMakeLists\.txt$|^requirements\.txt$|\.config\.)/;

function splitPath(path: string): PathParts {
  const segments = path.split('/');
  const dirList = segments.slice(0, -1);
  return { name: segments[segments.length - 1] ?? '', dirs: `/${dirList.join('/')}/`, dirList };
}

function hasDir(parts: PathParts, names: readonly string[]): boolean {
  return names.some((name) => parts.dirs.includes(`/${name}/`));
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Rule 1: explicit `linguist-*` attributes that are set. */
function classFromAttributes(values: AttributeValues): FileClass | null {
  if (values.vendored) return 'vendored';
  if (values.generated) return 'generated';
  if (values.documentation) return 'docs';
  return null;
}

function isVendoredPath(parts: PathParts): boolean {
  return hasDir(parts, VENDORED_DIRS) || VENDORED_NAME_RE.test(parts.name);
}

function isGeneratedPath(parts: PathParts, path: string, ctx: ClassifyContext): boolean {
  return (
    hasDir(parts, GENERATED_DIRS) ||
    GENERATED_NAME_RE.test(parts.name) ||
    ctx.generatedPaths.has(path)
  );
}

function isDocsPath(parts: PathParts): boolean {
  const isDocFile =
    (DOC_EXT_RE.test(parts.name) && !TXT_CONFIG_NAMES.has(parts.name)) ||
    DOC_NAME_RE.test(parts.name);
  return hasDir(parts, DOC_DIRS) || isDocFile;
}

function isDotPath(parts: PathParts): boolean {
  return parts.name.startsWith('.') || parts.dirList.some((dir) => dir.startsWith('.'));
}

/**
 * Classifies a path into exactly one class; the first matching rule wins (METRICS §2.5).
 * Rule numbers in comments refer to that table.
 */
export function classifyPath(path: string, ctx: ClassifyContext): FileClass {
  const parts = splitPath(path);
  const attributes = attributesFor(ctx.attributes, path);

  const explicit = classFromAttributes(attributes);
  if (explicit) return explicit; // 1
  if (LOCKFILES.has(parts.name)) return 'lockfile'; // 2

  // 1b: an explicitly unset attribute opts the path out of only its own automatic rule.
  if (attributes.vendored !== false && isVendoredPath(parts)) return 'vendored'; // 3
  if (attributes.generated !== false && isGeneratedPath(parts, path, ctx)) return 'generated'; // 4
  if (ctx.isBinary || BINARY_EXTENSIONS.has(extensionOf(parts.name))) return 'binary'; // 5
  if (hasDir(parts, TEST_DIRS) || TEST_NAME_RE.test(parts.name)) return 'test'; // 6
  if (attributes.documentation !== false && isDocsPath(parts)) return 'docs'; // 7
  if (isDotPath(parts) || CONFIG_NAME_RE.test(parts.name)) return 'config'; // 8
  return 'source'; // 9
}
