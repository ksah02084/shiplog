import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

// Every `'use client'` file is bundled for the browser, and so is everything it imports at run
// time. One stray import of the core barrel (`node:crypto`), a database package, full zod or a
// server-only module drags Node polyfills and tens of kilobytes into a chunk that loads on every
// page. This walks the real import graph of every client file and fails on such an import.
// Type-only imports are erased and do not count; a `'use server'` file is only a reference to the
// server in a client bundle, so the walk stops there.

const ROOT = resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'components', 'lib'];
const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

/** Packages a client file must not reach, exactly or by prefix. */
const FORBIDDEN_EXACT = new Set(['@shiplog/core', 'zod', 'server-only', 'pino', 'postgres']);
const FORBIDDEN_PREFIX = [
  '@shiplog/db',
  '@shiplog/config',
  '@shiplog/git',
  '@shiplog/github',
  'node:',
];
/** App modules that read the database or the environment. */
const FORBIDDEN_FILES = new Set(['lib/data.ts', 'lib/config.ts', 'lib/logger.ts']);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|int\.test)\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Run-time import specifiers of a file: type-only imports and exports are left out. */
export function runtimeSpecifiers(text: string): string[] {
  const found: string[] = [];
  const statement =
    /(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^;'"]*?\bfrom\s+)?['"]([^'"]+)['"]/g;
  for (const match of stripComments(text).matchAll(statement)) {
    if (match[1] === undefined) found.push(match[3] ?? '');
  }
  for (const match of stripComments(text).matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) {
    found.push(match[1] ?? '');
  }
  return found;
}

function resolveRelative(
  from: string,
  specifier: string,
  exists: (file: string) => boolean,
): string | null {
  const base = resolve(dirname(from), specifier);
  const candidates = [
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ];
  return candidates.find((candidate) => exists(candidate)) ?? null;
}

const isForbiddenPackage = (specifier: string) =>
  FORBIDDEN_EXACT.has(specifier) ||
  BUILTINS.has(specifier) ||
  FORBIDDEN_PREFIX.some(
    (prefix) => specifier.startsWith(prefix) && specifier !== '@shiplog/core/client',
  );

/** What a client file reaches that it must not, as `file -> specifier` lines. */
export function clientOffenders(
  entry: string,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
  exists: (file: string) => boolean = existsSync,
): string[] {
  const offenders: string[] = [];
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    // A server action is a reference in the browser; its imports stay on the server.
    if (file !== entry && /^\s*['"]use server['"]/.test(text)) continue;
    for (const specifier of runtimeSpecifiers(text)) {
      if (specifier.startsWith('.')) {
        const target = resolveRelative(file, specifier, exists);
        if (target === null) continue;
        if (FORBIDDEN_FILES.has(relative(ROOT, target))) {
          offenders.push(`${relative(ROOT, file)} -> ${relative(ROOT, target)}`);
        } else queue.push(target);
      } else if (isForbiddenPackage(specifier)) {
        offenders.push(`${relative(ROOT, file)} -> ${specifier}`);
      }
    }
  }
  return offenders;
}

describe('client bundles', () => {
  const clientFiles = SOURCE_DIRS.flatMap((dir) => sourceFiles(resolve(ROOT, dir))).filter((file) =>
    /^\s*['"]use client['"]/.test(readFileSync(file, 'utf8')),
  );

  test('the walk finds the client components', () => {
    const names = clientFiles.map((file) => relative(ROOT, file));
    expect(names).toEqual(
      expect.arrayContaining([
        'components/layout/command-menu.tsx',
        'components/charts/chart.tsx',
        'components/data/range-picker.tsx',
      ]),
    );
  });

  test.each(clientFiles.map((file) => relative(ROOT, file)))(
    '%s reaches no server-only module',
    (name) => {
      expect(clientOffenders(resolve(ROOT, name))).toEqual([]);
    },
  );
});

describe('the detector', () => {
  const files: Record<string, string> = {
    '/a/client.tsx':
      "'use client';\nimport { x } from './mid';\nimport type { T } from '@shiplog/db/read';\n",
    '/a/mid.ts': "import { sha } from '@shiplog/core';\nexport const x = sha;\n",
  };
  test('flags a run-time import of the core barrel and ignores type-only imports', () => {
    expect(
      clientOffenders(
        '/a/client.tsx',
        (file) => files[file] ?? '',
        (file) => file in files,
      ),
    ).toEqual([expect.stringContaining('-> @shiplog/core')]);
  });

  test('allows the browser-safe entry points and zod/mini', () => {
    const ok: Record<string, string> = {
      '/b/c.tsx':
        "'use client';\nimport { a } from '@shiplog/core/client';\nimport { z } from 'zod/mini';\n",
    };
    expect(
      clientOffenders(
        '/b/c.tsx',
        (file) => ok[file] ?? '',
        (file) => file in ok,
      ),
    ).toEqual([]);
  });

  test('flags Node built-ins, server-only and full zod; stops at a server action', () => {
    const bad: Record<string, string> = {
      '/d/c.tsx':
        "'use client';\nimport 'server-only';\nimport z from 'zod';\nimport fs from 'node:fs';\nimport { go } from './act';\n",
      '/d/act.ts': "'use server';\nimport { db } from '@shiplog/db';\n",
    };
    expect(
      clientOffenders(
        '/d/c.tsx',
        (file) => bad[file] ?? '',
        (file) => file in bad,
      ),
    ).toHaveLength(3);
  });
});
