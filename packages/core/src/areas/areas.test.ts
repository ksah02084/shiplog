import { describe, expect, test } from 'vitest';
import { buildLineage } from './lineage';
import { type DirInfo, detectModules, isManifestFile, isTestFixtureDir } from './modules';
import { summarizePrFiles } from './pr-areas';
import { buildAreaRows, emptyClassCounts, moduleAreaIds, weeklyAreaIds } from './rows';
import { baseName, buildAreaTree, dirOf } from './tree';

describe('buildAreaTree', () => {
  const tree = buildAreaTree(
    ['README.md', 'src/a.ts', 'src/lib/b.ts', 'src/lib/deep/c.ts', 'docs/x.md'],
    'widgets',
  );

  test('every directory with files is an area, in path order, root first', () => {
    expect(tree.areas.map((a) => [a.id, a.path, a.parentId, a.depth, a.name])).toEqual([
      [0, '', null, 0, 'widgets'],
      [1, 'docs', 0, 1, 'docs'],
      [2, 'src', 0, 1, 'src'],
      [3, 'src/lib', 2, 2, 'lib'],
      [4, 'src/lib/deep', 3, 3, 'deep'],
    ]);
    for (const area of tree.areas) {
      if (area.parentId !== null) expect(area.parentId).toBeLessThan(area.id);
    }
  });

  test('chains run from the area up to the root', () => {
    expect(tree.chainOf(4)).toEqual([4, 3, 2, 0]);
    expect(tree.chainOf(0)).toEqual([0]);
    expect(tree.idOfDir('src/lib')).toBe(3);
    expect(tree.idOfDir('nope')).toBeUndefined();
  });

  test('a file belongs to its directory, else the deepest existing ancestor, else the root', () => {
    expect(tree.deepestAreaId('src/lib/b.ts')).toBe(3);
    expect(tree.deepestAreaId('README.md')).toBe(0);
    expect(tree.deepestAreaId('src/lib/gone/old.ts')).toBe(3);
    expect(tree.deepestAreaId('src/lib/gone/deeper/old.ts')).toBe(3);
    expect(tree.deepestAreaId('removed/dir/x.ts')).toBe(0);
  });

  test('an empty tree has only the root', () => {
    expect(buildAreaTree([], 'r').areas).toHaveLength(1);
  });

  test('path helpers', () => {
    expect(dirOf('a/b/c.ts')).toBe('a/b');
    expect(dirOf('c.ts')).toBe('');
    expect(baseName('a/b/c.ts')).toBe('c.ts');
  });
});

const dir = (path: string, manifests: string[] = [], isExcluded = false): DirInfo => ({
  path,
  manifests,
  isExcluded,
});

describe('detectModules', () => {
  test('manifest rule: directories with manifests at depth 1-4 when there are at least two', () => {
    const result = detectModules([
      dir(''),
      dir('apps'),
      dir('apps/web', ['package.json']),
      dir('apps/web/src'),
      dir('apps/api', ['package.json', 'Dockerfile'.replace('Dockerfile', 'tsconfig.json')]),
      dir('packages'),
      dir('packages/core', ['package.json']),
      dir('docs'),
    ]);
    expect(result.modules).toEqual([
      { path: '', kind: 'root', manifest: null },
      { path: 'apps/api', kind: 'manifest', manifest: 'package.json' },
      { path: 'apps/web', kind: 'manifest', manifest: 'package.json' },
      { path: 'packages/core', kind: 'manifest', manifest: 'package.json' },
    ]);
    expect(result.moduleOf('apps/web/src')).toBe('apps/web');
    expect(result.moduleOf('apps/web')).toBe('apps/web');
    expect(result.moduleOf('apps')).toBe('');
    expect(result.moduleOf('docs')).toBe('');
    expect(result.moduleOf('')).toBe('');
  });

  test('manifest rule skips excluded directories and depths beyond 4', () => {
    const result = detectModules([
      dir(''),
      dir('a', ['go.mod']),
      dir('b', ['Cargo.toml']),
      dir('c/d/e/f/g', ['package.json']),
      dir('node_modules/x', ['package.json'], true),
      dir('test/fixtures/app', ['package.json'], true),
    ]);
    expect(result.modules.map((m) => m.path)).toEqual(['', 'a', 'b']);
  });

  test('one manifest module is not enough: the top-level rule applies', () => {
    const result = detectModules([
      dir(''),
      dir('server', ['package.json']),
      dir('client'),
      dir('docs'),
    ]);
    expect(result.modules).toEqual([
      { path: '', kind: 'root', manifest: null },
      { path: 'client', kind: 'top_level', manifest: null },
      { path: 'docs', kind: 'top_level', manifest: null },
      { path: 'server', kind: 'top_level', manifest: null },
    ]);
  });

  test('top-level rule replaces container directories by their children', () => {
    const result = detectModules([
      dir(''),
      dir('src'),
      dir('src/auth'),
      dir('src/billing'),
      dir('packages'),
      dir('packages/ui'),
      dir('docs'),
      dir('lib'),
    ]);
    // `lib` has no child directory, so it stays a module of its own.
    expect(result.modules.map((m) => [m.path, m.kind])).toEqual([
      ['', 'root'],
      ['docs', 'top_level'],
      ['lib', 'top_level'],
      ['packages/ui', 'top_level'],
      ['src/auth', 'top_level'],
      ['src/billing', 'top_level'],
    ]);
    expect(result.moduleOf('src/auth/deep/dir')).toBe('src/auth');
    // Files directly in `src` are outside every module.
    expect(result.moduleOf('src')).toBe('');
  });

  test('containers nest: src/lib/x expands twice', () => {
    const result = detectModules([dir(''), dir('src'), dir('src/lib'), dir('src/lib/x')]);
    expect(result.modules.map((m) => m.path)).toEqual(['', 'src/lib/x']);
  });

  test('a repository without directories has only the root module', () => {
    expect(detectModules([dir('')]).modules).toEqual([{ path: '', kind: 'root', manifest: null }]);
  });

  test.each([
    ['package.json', true],
    ['Cargo.toml', true],
    ['go.mod', true],
    ['pyproject.toml', true],
    ['setup.py', true],
    ['pom.xml', true],
    ['build.gradle', true],
    ['build.gradle.kts', true],
    ['App.csproj', true],
    ['mix.exs', true],
    ['Gemfile', true],
    ['thing.gemspec', true],
    ['composer.json', true],
    ['pubspec.yaml', true],
    ['tsconfig.json', false],
    ['README.md', false],
    ['package.json.bak', false],
  ])('isManifestFile(%s) = %s', (name, expected) => {
    expect(isManifestFile(name)).toBe(expected);
  });
});

describe('buildLineage', () => {
  const head = new Set(['src/c.ts', 'src/a.ts', 'keep.ts']);
  const lineage = buildLineage(
    [
      { oldPath: 'src/b.ts', newPath: 'src/c.ts', order: 9 },
      { oldPath: 'src/a.ts', newPath: 'src/b.ts', order: 5 },
      { oldPath: 'gone.ts', newPath: 'gone2.ts', order: 4 },
    ],
    head,
  );

  test('follows a chain of renames to the HEAD path', () => {
    expect(lineage('src/a.ts', 1)).toBe('src/c.ts');
    expect(lineage('src/b.ts', 5)).toBe('src/c.ts');
    expect(lineage.terminal('src/a.ts', 1)).toBe('src/c.ts');
  });

  test('a path reused after its rename belongs to the new file', () => {
    expect(lineage('src/a.ts', 5)).toBe('src/a.ts');
    expect(lineage('src/a.ts', 7)).toBe('src/a.ts');
  });

  test('paths never renamed resolve to themselves when they exist at HEAD', () => {
    expect(lineage('keep.ts', 1)).toBe('keep.ts');
  });

  test('deleted files have no HEAD lineage but keep a stable terminal path', () => {
    expect(lineage('gone.ts', 1)).toBeNull();
    expect(lineage('gone2.ts', 1)).toBeNull();
    expect(lineage.terminal('gone.ts', 1)).toBe('gone2.ts');
    expect(lineage.terminal('unknown.ts', 3)).toBe('unknown.ts');
  });
});

describe('summarizePrFiles', () => {
  const tree = buildAreaTree(['a/x.ts', 'a/sub/y.ts', 'b/z.ts', 'README.md'], 'r');
  const modules = detectModules([
    { path: '', manifests: [], isExcluded: false },
    { path: 'a', manifests: [], isExcluded: false },
    { path: 'a/sub', manifests: [], isExcluded: false },
    { path: 'b', manifests: [], isExcluded: false },
  ]);
  const moduleOf = moduleAreaIds(tree, modules);
  const ctx = {
    tree,
    moduleAreaOf: (id: number) => moduleOf[id] ?? 0,
    classOf: (path: string) =>
      path.endsWith('.lock')
        ? ('lockfile' as const)
        : path.endsWith('.md')
          ? ('docs' as const)
          : ('source' as const),
  };

  test('lines of counted files go to the module with the most lines', () => {
    const result = summarizePrFiles(
      [
        { path: 'a/x.ts', additions: 10, deletions: 2 },
        { path: 'b/z.ts', additions: 20, deletions: 0 },
        { path: 'b/yarn.lock', additions: 900, deletions: 0 },
        { path: 'a/sub/y.ts', additions: 1, deletions: 1 },
      ],
      ctx,
    );
    // module a: 12 + 2 (a/x.ts and a/sub/y.ts); module b: 20; the lockfile adds nothing.
    expect(result.linesEffective).toBe(34);
    expect(result.primaryAreaId).toBe(tree.idOfDir('b'));
    expect(result.moduleAreaIds).toEqual([tree.idOfDir('a'), tree.idOfDir('b')]);
    expect(result.areaIds).toEqual([0, 1, 2, 3]);
  });

  test('ties go to the lowest area id; outliers add no lines', () => {
    const tie = summarizePrFiles(
      [
        { path: 'b/z.ts', additions: 5, deletions: 0 },
        { path: 'a/x.ts', additions: 5, deletions: 0 },
        { path: 'a/big.ts', additions: 6000, deletions: 0 },
      ],
      ctx,
    );
    expect(tie.linesEffective).toBe(10);
    expect(tie.primaryAreaId).toBe(tree.idOfDir('a'));
  });

  test('a PR with only non-counted files has no primary area', () => {
    const result = summarizePrFiles([{ path: 'yarn.lock', additions: 5, deletions: 1 }], ctx);
    expect(result).toEqual({
      linesEffective: 0,
      primaryAreaId: null,
      moduleAreaIds: [],
      areaIds: [],
    });
    expect(summarizePrFiles([], ctx).primaryAreaId).toBeNull();
  });
});

describe('buildAreaRows', () => {
  test('rolls HEAD files up the subtree and attaches module flags and commit stats', () => {
    const tree = buildAreaTree(['app/a.ts', 'app/lib/b.ts', 'docs/x.md', 'README.md'], 'widgets');
    const modules = detectModules(
      tree.areas.map((a) => ({ path: a.path, manifests: [], isExcluded: false })),
    );
    const rows = buildAreaRows({
      tree,
      modules,
      headFiles: [
        { path: 'app/a.ts', fileClass: 'source', lineCount: 10 },
        { path: 'app/lib/b.ts', fileClass: 'test', lineCount: 5 },
        { path: 'docs/x.md', fileClass: 'docs', lineCount: 7 },
        { path: 'README.md', fileClass: 'docs', lineCount: 3 },
      ],
      stats: [
        {
          areaId: 1,
          commits: 4,
          linesAddedEffective: 30,
          linesDeletedEffective: 6,
          contributors: 2,
          firstActivityAt: Date.UTC(2026, 0, 5),
          lastActivityAt: Date.UTC(2026, 0, 9),
        },
      ],
    });
    const byPath = Object.fromEntries(rows.map((r) => [r.path, r]));
    expect(byPath['']).toMatchObject({
      id: 0,
      name: 'widgets',
      isModule: true,
      moduleKind: 'root',
      fileCount: 4,
      ownershipLines: 15,
    });
    expect(byPath['']?.filesByClass).toEqual({
      ...emptyClassCounts(),
      source: 1,
      test: 1,
      docs: 2,
    });
    expect(byPath.app).toMatchObject({
      id: 1,
      isModule: true,
      moduleKind: 'top_level',
      fileCount: 2,
      ownershipLines: 15,
      commits: 4,
      linesAddedEffective: 30,
      contributors: 2,
      firstActivityAt: new Date(Date.UTC(2026, 0, 5)),
      lastActivityAt: new Date(Date.UTC(2026, 0, 9)),
      risk: 'none',
      busFactor: null,
    });
    expect(byPath['app/lib']).toMatchObject({
      isModule: false,
      moduleKind: null,
      fileCount: 1,
      commits: 0,
    });
    expect(byPath['app/lib']?.firstActivityAt).toBeNull();
    // Subtree totals: the root equals the sum of its direct files and its children.
    expect(byPath['']?.fileCount).toBe(
      1 + (byPath.docs?.fileCount ?? 0) + (byPath.app?.fileCount ?? 0),
    );
  });
});

describe('isTestFixtureDir', () => {
  test.each([
    ['test/fixtures/app', true],
    ['packages/x/testdata/y', true],
    ['__mocks__', true],
    ['e2e', false],
    ['tests/integration', false],
    ['packages/testing', false],
    ['src/fixtures-lib', false],
  ])('%s -> %s', (path, expected) => {
    expect(isTestFixtureDir(path)).toBe(expected);
  });

  test('e2e, tests and testing workspace packages are modules; fixture packages are not', () => {
    const dirs = [
      dir(''),
      dir('e2e', ['package.json']),
      dir('tests', ['package.json']),
      dir('packages'),
      dir('packages/testing', ['package.json']),
      dir('fixtures/app', ['package.json'], true),
    ];
    expect(detectModules(dirs).modules.map((m) => m.path)).toEqual([
      '',
      'e2e',
      'packages/testing',
      'tests',
    ]);
  });
});

describe('weeklyAreaIds', () => {
  const tree = buildAreaTree(
    [
      'README.md',
      'apps/web/src/a/b/c.ts',
      'apps/web/src/a/d.ts',
      'apps/api/x.ts',
      'libs/deep/er/est/f.ts',
    ],
    'r',
  );
  const modules = detectModules(
    tree.areas.map((a) => ({
      path: a.path,
      manifests: a.path === 'apps/web' || a.path === 'apps/api' ? ['package.json'] : [],
      isExcluded: false,
    })),
  );

  test('root, depth <= 2 and modules with their ancestors; deeper non-module areas are left out', () => {
    const ids = weeklyAreaIds(tree, modules);
    const paths = [...ids].map((id) => tree.areas[id]?.path).sort();
    expect(paths).toEqual(['', 'apps', 'apps/api', 'apps/web', 'libs', 'libs/deep']);
    expect(ids.has(tree.idOfDir('apps/web/src') as number)).toBe(false);
    expect(ids.has(tree.idOfDir('libs/deep/er') as number)).toBe(false);
  });

  test('a module deeper than 2 brings its whole ancestor chain', () => {
    const deepTree = buildAreaTree(['a/b/c/d/x.ts', 'a/y.ts'], 'r');
    const deepModules = detectModules(
      deepTree.areas.map((a) => ({
        path: a.path,
        manifests: a.path === 'a/b/c/d' ? ['go.mod'] : [],
        isExcluded: false,
      })),
    );
    // One manifest module is not enough for the manifest rule; force two.
    const two = detectModules([
      ...deepTree.areas.map((a) => ({
        path: a.path,
        manifests: a.path === 'a/b/c/d' || a.path === 'a' ? ['go.mod'] : [],
        isExcluded: false,
      })),
    ]);
    expect(deepModules.modules).toHaveLength(2); // root + top-level `a`
    const ids = weeklyAreaIds(deepTree, two);
    expect([...ids].map((id) => deepTree.areas[id]?.path).sort()).toEqual([
      '',
      'a',
      'a/b',
      'a/b/c',
      'a/b/c/d',
    ]);
  });
});
