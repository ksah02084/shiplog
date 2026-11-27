import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

// `@shiplog/core/client` is imported by client components, so nothing reachable from it may pull in
// Node built-ins (the core barrel reaches `node:crypto` through its hashing helpers). This walks
// the real import graph of the entry file and checks every specifier.

const ENTRY = resolve(__dirname, '../../../packages/core/src/client.ts');
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

function resolveRelative(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [`${base}.ts`, resolve(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`cannot resolve ${specifier} from ${from}`);
}

function walk(entry: string): { files: Set<string>; external: Map<string, string> } {
  const files = new Set<string>();
  const external = new Map<string, string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || files.has(file)) continue;
    files.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
      const specifier = match[1] ?? '';
      if (specifier.startsWith('.')) queue.push(resolveRelative(file, specifier));
      else external.set(specifier, file);
    }
  }
  return { files, external };
}

describe('@shiplog/core/client', () => {
  const { files, external } = walk(ENTRY);

  test('the walk reaches the modules it re-exports', () => {
    const names = [...files].map((file) => file.split('/src/')[1]);
    expect(names).toEqual(
      expect.arrayContaining([
        'client.ts',
        'repo-url/parse-repo-url.ts',
        'errors/app-error.ts',
        'metrics/registry.ts',
        'time/range.ts',
      ]),
    );
  });

  test('nothing reachable imports a Node built-in', () => {
    const offenders = [...external].filter(([specifier]) => BUILTINS.has(specifier));
    expect(offenders).toEqual([]);
  });

  test('nothing reachable imports a package at all', () => {
    expect([...external.keys()]).toEqual([]);
  });
});
