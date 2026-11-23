import { describe, expect, test } from 'vitest';
import type { FileClass } from '../types';
import {
  CLASSIFIER_VERSION,
  type ClassifyContext,
  COUNTED_CLASSES,
  classifyPath,
  OWNERSHIP_CLASSES,
} from './classify-path';
import { parseGitattributes } from './gitattributes';

function ctx(
  overrides: Omit<Partial<ClassifyContext>, 'attributes'> & { attributes?: string } = {},
): ClassifyContext {
  const { attributes = '', ...rest } = overrides;
  return { attributes: parseGitattributes(attributes), generatedPaths: new Set(), ...rest };
}

type Row = [path: string, expected: FileClass];

function run(rows: Row[], context: ClassifyContext = ctx()) {
  test.each(rows)('%s -> %s', (path, expected) => {
    expect(classifyPath(path, context)).toBe(expected);
  });
}

describe('rule 1: gitattributes set', () => {
  const attributes = [
    'legacy/* linguist-vendored',
    'schema/*.ts linguist-generated=true',
    'notes/*.ts linguist-documentation',
  ].join('\n');
  test.each<Row>([
    ['legacy/a.ts', 'vendored'],
    ['schema/a.ts', 'generated'],
    ['notes/a.ts', 'docs'],
    ['other/a.ts', 'source'],
  ])('%s -> %s', (path, expected) => {
    expect(classifyPath(path, ctx({ attributes }))).toBe(expected);
  });

  test('attribute beats later rules (lockfile)', () => {
    expect(classifyPath('yarn.lock', ctx({ attributes: 'yarn.lock linguist-vendored' }))).toBe(
      'vendored',
    );
  });
});

describe('rule 1b: explicit unset skips only its own rule', () => {
  test.each<[string, string, FileClass]>([
    // vendored unset: only the vendored rule is skipped
    ['vendor/a.js', '-linguist-vendored', 'source'],
    ['vendor/a.js', 'linguist-vendored=false', 'source'],
    ['a.min.js', '-linguist-vendored', 'source'],
    ['dist/a.js', '-linguist-vendored', 'generated'],
    ['vendor/a.js', '', 'vendored'],
    // generated unset: only the generated rule is skipped
    ['dist/a.js', 'linguist-generated=false', 'source'],
    ['dist/a.js', '-linguist-generated', 'source'],
    ['api/a.pb.go', '-linguist-generated', 'source'],
    ['vendor/a.js', '-linguist-generated', 'vendored'],
    ['dist/a.js', '', 'generated'],
    // documentation: set forces docs, unset skips only the docs rule
    ['src/a.ts', 'linguist-documentation', 'docs'],
    ['docs/a.md', '-linguist-documentation', 'source'],
    ['docs/package.json', 'linguist-documentation=false', 'config'],
    ['README.md', '-linguist-documentation', 'source'],
    ['test/a.md', '-linguist-documentation', 'test'],
    ['dist/a.md', '-linguist-documentation', 'generated'],
    ['docs/a.md', '', 'docs'],
  ])('%s with %j -> %s', (path, attr, expected) => {
    expect(classifyPath(path, ctx({ attributes: `* ${attr}` }))).toBe(expected);
  });

  test('also ignores a generated marker from the blob', () => {
    const context = ctx({
      attributes: 'a.js -linguist-generated',
      generatedPaths: new Set(['a.js']),
    });
    expect(classifyPath('a.js', context)).toBe('source');
  });

  test('unset vendored does not ignore a generated marker', () => {
    const context = ctx({
      attributes: 'a.js -linguist-vendored',
      generatedPaths: new Set(['a.js']),
    });
    expect(classifyPath('a.js', context)).toBe('generated');
  });

  test('later rules can unset, and later set wins again', () => {
    const attributes = 'vendor/** -linguist-vendored\nvendor/x/** linguist-vendored';
    expect(classifyPath('vendor/a.js', ctx({ attributes }))).toBe('source');
    expect(classifyPath('vendor/x/a.js', ctx({ attributes }))).toBe('vendored');
  });

  test('!attr resets an earlier unset, restoring the path rules', () => {
    const attributes = '* -linguist-vendored\n* !linguist-vendored';
    expect(classifyPath('vendor/a.js', ctx({ attributes }))).toBe('vendored');
  });

  test('!attr overrides an earlier set', () => {
    const attributes = 'legacy/** linguist-vendored\nlegacy/mine/** !linguist-vendored';
    expect(classifyPath('legacy/other/x.js', ctx({ attributes }))).toBe('vendored');
    expect(classifyPath('legacy/mine/x.js', ctx({ attributes }))).toBe('source');
  });

  test('unset does not skip later rules (binary still applies)', () => {
    expect(classifyPath('vendor/a.png', ctx({ attributes: '* -linguist-vendored' }))).toBe(
      'binary',
    );
  });
});

describe('rule 2: lockfiles', () => {
  run([
    ['package-lock.json', 'lockfile'],
    ['apps/web/pnpm-lock.yaml', 'lockfile'],
    ['yarn.lock', 'lockfile'],
    ['Cargo.lock', 'lockfile'],
    ['go.sum', 'lockfile'],
    ['flake.lock', 'lockfile'],
    ['Pipfile.lock', 'lockfile'],
    ['package.json', 'config'],
    ['my-yarn.lock.txt', 'docs'],
    ['cargo.lock', 'source'],
  ]);

  test('every listed lockfile name', () => {
    const names = `package-lock.json npm-shrinkwrap.json pnpm-lock.yaml yarn.lock bun.lock bun.lockb
      deno.lock Cargo.lock Gemfile.lock poetry.lock uv.lock Pipfile.lock pdm.lock composer.lock go.sum
      mix.lock pubspec.lock Podfile.lock Package.resolved packages.lock.json gradle.lockfile flake.lock
      conan.lock`.split(/\s+/);
    for (const name of names) expect(classifyPath(name, ctx())).toBe('lockfile');
  });
});

describe('rule 3: vendored', () => {
  run([
    ['node_modules/a/index.js', 'vendored'],
    ['packages/x/node_modules/a.js', 'vendored'],
    ['vendor/lib.go', 'vendored'],
    ['vendors/lib.js', 'vendored'],
    ['third_party/a.c', 'vendored'],
    ['third-party/a.c', 'vendored'],
    ['thirdparty/a.c', 'vendored'],
    ['external/a.c', 'vendored'],
    ['bower_components/a.js', 'vendored'],
    ['ios/Pods/a.m', 'vendored'],
    ['Carthage/a.swift', 'vendored'],
    ['.yarn/releases/yarn-4.cjs', 'vendored'],
    ['.yarn/plugins/p.cjs', 'vendored'],
    ['public/app.min.js', 'vendored'],
    ['public/app.min.css', 'vendored'],
    ['public/app-min.js', 'vendored'],
    ['.yarn/cache/x.zip', 'binary'],
    ['src/vendor.ts', 'source'],
    ['src/vendored/a.ts', 'source'],
    ['src/min.js', 'source'],
    ['pods/a.m', 'source'],
  ]);
});

describe('rule 4: generated', () => {
  run([
    ['dist/a.js', 'generated'],
    ['packages/x/build/a.js', 'generated'],
    ['out/a.js', 'generated'],
    ['target/debug/a.rs', 'generated'],
    ['.next/server/a.js', 'generated'],
    ['src/__generated__/a.ts', 'generated'],
    ['src/generated/a.ts', 'generated'],
    ['src/gen/a.ts', 'generated'],
    ['api/a.pb.go', 'generated'],
    ['api/a_pb2.py', 'generated'],
    ['api/a_pb2_grpc.py', 'generated'],
    ['api/a.pb.cc', 'generated'],
    ['api/a.pb.h', 'generated'],
    ['lib/a.g.dart', 'generated'],
    ['lib/a.freezed.dart', 'generated'],
    ['Form.designer.cs', 'generated'],
    ['src/a.generated.ts', 'generated'],
    ['src/a.gen.ts', 'generated'],
    ['dist/a.js.map', 'generated'],
    ['a.js.map', 'generated'],
    ['src/__snapshots__/a.test.ts.snap', 'generated'],
    ['a.snap', 'generated'],
    ['src/builder.ts', 'source'],
    ['src/generator.ts', 'source'],
    ['src/outline.ts', 'source'],
    ['src/a.generator.ts', 'source'],
  ]);

  test('generated marker in the HEAD blob applies to that path', () => {
    const context = ctx({ generatedPaths: new Set(['src/schema.ts']) });
    expect(classifyPath('src/schema.ts', context)).toBe('generated');
    expect(classifyPath('src/other.ts', context)).toBe('source');
  });
});

describe('rule 5: binary', () => {
  run([
    ['logo.png', 'binary'],
    ['a/b/photo.JPG', 'binary'],
    ['font.woff2', 'binary'],
    ['clip.mp4', 'binary'],
    ['bundle.zip', 'binary'],
    ['doc.pdf', 'binary'],
    ['mod.wasm', 'binary'],
    ['lib.jar', 'binary'],
    ['A.class', 'binary'],
    ['lib.so', 'binary'],
    ['lib.dll', 'binary'],
    ['tool.exe', 'binary'],
    ['data.bin', 'binary'],
    ['data.parquet', 'binary'],
    ['data.avro', 'binary'],
    ['app.sqlite', 'binary'],
    ['app.db', 'binary'],
    ['arr.npy', 'binary'],
    ['m.onnx', 'binary'],
    ['m.pt', 'binary'],
    ['m.h5', 'binary'],
    ['icon.svg', 'binary'],
    ['data.csv', 'binary'],
    ['data.tsv', 'binary'],
    ['src/png.ts', 'source'],
    ['png', 'source'],
    ['src/a.pngx', 'source'],
  ]);

  test('numstat or blob binary flag', () => {
    expect(classifyPath('src/odd.dat', ctx({ isBinary: true }))).toBe('binary');
    expect(classifyPath('src/odd.dat', ctx({ isBinary: false }))).toBe('source');
  });
});

describe('rule 6: test', () => {
  run([
    ['test/a.ts', 'test'],
    ['tests/a.ts', 'test'],
    ['src/__tests__/a.ts', 'test'],
    ['spec/a.rb', 'test'],
    ['specs/a.rb', 'test'],
    ['e2e/a.ts', 'test'],
    ['testing/a.ts', 'test'],
    ['testdata/a.txt', 'test'],
    ['fixtures/a.json', 'test'],
    ['src/__mocks__/a.ts', 'test'],
    ['src/a.test.ts', 'test'],
    ['src/a.spec.tsx', 'test'],
    ['pkg/a_test.go', 'test'],
    ['tests_/a.py', 'source'],
    ['test_a.py', 'test'],
    ['a_test.py', 'test'],
    ['src/FooTest.java', 'test'],
    ['src/FooTests.java', 'test'],
    ['src/FooTest.kt', 'test'],
    ['src/FooTests.cs', 'test'],
    ['spec/a_spec.rb', 'test'],
    ['lib/a_spec.rb', 'test'],
    ['src/contest.ts', 'source'],
    ['src/test.ts', 'source'],
    ['src/a.py', 'source'],
    ['src/testing.ts', 'source'],
    ['src/FooTests.kt', 'source'],
    ['test/notes.txt', 'test'],
  ]);
});

describe('rule 7: docs', () => {
  run([
    ['docs/a.png', 'binary'],
    ['docs/guide.ts', 'docs'],
    ['doc/a.ts', 'docs'],
    ['documentation/a.ts', 'docs'],
    ['a.md', 'docs'],
    ['a.mdx', 'docs'],
    ['a.rst', 'docs'],
    ['a.adoc', 'docs'],
    ['notes.txt', 'docs'],
    ['README', 'docs'],
    ['README.markdown', 'docs'],
    ['CHANGELOG', 'docs'],
    ['CONTRIBUTING', 'docs'],
    ['LICENSE', 'docs'],
    ['LICENSE-MIT', 'docs'],
    ['NOTICE', 'docs'],
    ['src/readme.ts', 'docs'],
    ['src/docs.ts', 'source'],
    ['src/a.md.ts', 'source'],
  ]);
});

describe('rule 8: config', () => {
  run([
    ['.gitignore', 'config'],
    ['.github/workflows/ci.yml', 'config'],
    ['.vscode/settings.json', 'config'],
    ['.eslintrc.cjs', 'config'],
    ['data.json', 'config'],
    ['a.jsonc', 'config'],
    ['a.yaml', 'config'],
    ['a.yml', 'config'],
    ['a.toml', 'config'],
    ['a.ini', 'config'],
    ['a.cfg', 'config'],
    ['a.conf', 'config'],
    ['a.properties', 'config'],
    ['a.xml', 'config'],
    ['app.env.example', 'config'],
    ['Dockerfile', 'config'],
    ['Dockerfile.prod', 'config'],
    ['docker-compose.yml', 'config'],
    ['docker-compose', 'config'],
    ['Makefile', 'config'],
    ['CMakeLists.txt', 'config'],
    ['requirements.txt', 'config'],
    ['backend/requirements.txt', 'config'],
    ['docs/requirements.txt', 'docs'],
    ['requirements-dev.txt', 'docs'],
    ['readme', 'docs'],
    ['Readme.rst', 'docs'],
    ['license', 'docs'],
    ['Changelog', 'docs'],
    ['contributing.txt', 'docs'],
    ['notice', 'docs'],
    ['config.xml', 'config'],
    ['src/main/AndroidManifest.xml', 'config'],
    ['.hidden/a.ts', 'config'],
    ['src/.hidden', 'config'],
    ['vite.config.ts', 'config'],
    ['tsconfig.json', 'config'],
    ['package.json', 'config'],
    ['pyproject.toml', 'config'],
    ['setup.cfg', 'config'],
    ['go.mod', 'config'],
    ['build.gradle', 'config'],
    ['build.gradle.kts', 'config'],
    ['App.csproj', 'config'],
    ['App.sln', 'config'],
    ['main.tf', 'config'],
    ['flake.nix', 'config'],
    ['src/Makefile.ts', 'source'],
    ['src/configure.ts', 'source'],
  ]);
});

describe('rule 9: source', () => {
  run([
    ['src/index.ts', 'source'],
    ['main.go', 'source'],
    ['lib/a.py', 'source'],
    ['a', 'source'],
  ]);
});

describe('precedence', () => {
  run([
    ['vendor/foo.test.js', 'vendored'],
    ['test/fixtures/logo.png', 'binary'],
    ['docs/package.json', 'docs'],
    ['dist/a.test.js', 'generated'],
    ['node_modules/a/yarn.lock', 'lockfile'],
    ['test/__snapshots__/a.snap', 'generated'],
    ['test/package.json', 'test'],
    ['.github/README.md', 'docs'],
    ['dist/.eslintrc', 'generated'],
    ['docs/vendor/a.md', 'vendored'],
  ]);

  test('generated marker beats binary flag', () => {
    const context = ctx({ generatedPaths: new Set(['a.dat']), isBinary: true });
    expect(classifyPath('a.dat', context)).toBe('generated');
  });
});

describe('constants', () => {
  test('version', () => expect(CLASSIFIER_VERSION).toBe(1));
  test('counted classes', () => {
    expect([...COUNTED_CLASSES].sort()).toEqual(['config', 'docs', 'source', 'test']);
  });
  test('ownership classes', () => {
    expect([...OWNERSHIP_CLASSES].sort()).toEqual(['source', 'test']);
  });
});
