import { describe, expect, test } from 'vitest';
import type { FileClass, RawFileChange } from '../types';
import { detectSweep, SWEEP_VERSION, type SweepContext } from './detect-sweep';
import { isOutlier, OUTLIER_LINE_THRESHOLD } from './is-outlier';

const SHA = 'a'.repeat(40);

function file(path: string, additions: number, deletions: number): RawFileChange {
  return { path, oldPath: null, additions, deletions };
}

/** `n` balanced files under src/ (a = d = 10) unless overridden. */
function files(
  n: number,
  make: (i: number) => RawFileChange = (i) => file(`src/f${i}.ts`, 10, 10),
) {
  return Array.from({ length: n }, (_, i) => make(i));
}

const classOf = (path: string): FileClass => (path.endsWith('.lock') ? 'lockfile' : 'source');

function ctx(ignoreRevs: string[] = []): SweepContext {
  return { ignoreRevs: new Set(ignoreRevs), classOf };
}

function sweep(subject: string, list: RawFileChange[], context = ctx()) {
  return detectSweep({ sha: SHA, subject, files: list }, context);
}

describe('S1 blame_ignore_revs', () => {
  test('listed sha is a sweep regardless of shape', () => {
    expect(sweep('fix a bug', files(1), ctx([SHA]))).toEqual({
      isSweep: true,
      reason: 'blame_ignore_revs',
    });
  });
  test('unlisted sha is not', () => {
    expect(sweep('fix a bug', files(1), ctx(['b'.repeat(40)]))).toEqual({
      isSweep: false,
      reason: null,
    });
  });
});

describe('S2 message', () => {
  test.each([
    ['20 files', 'run prettier', 20, true],
    ['19 files', 'run prettier', 19, false],
    ['21 files', 'run prettier', 21, true],
    ['no keyword', 'rename things', 30, false],
  ])('%s', (_name, subject, count, expected) => {
    expect(
      sweep(
        subject,
        files(count, (i) => file(`src/f${i}.ts`, 1, 0)),
      ).isSweep,
    ).toBe(expected);
  });

  test.each([
    'Format code',
    'reformat all',
    're-format',
    'gofmt ./...',
    'rustfmt',
    'clang-format',
    'isort imports',
    'ruff format',
    'lint fix',
    'lint-fix',
    'lintfix',
    'eslint --fix',
    'autofix',
    'codemod: rename api',
    'update license headers',
    'copyright header',
    'strip trailing spaces',
    'fix whitespace',
    'normalize line endings',
    'CRLF to LF',
    'apply black',
    'formatted',
    'formatting',
  ])('keyword in %j', (subject) => {
    const result = sweep(
      subject,
      files(20, (i) => file(`src/f${i}.ts`, 1, 0)),
    );
    expect(result).toEqual({ isSweep: true, reason: 'message' });
  });

  test.each(['informative', 'blackbird', 'platform', 'transformation'])(
    'word boundary: %j does not match',
    (subject) => {
      expect(
        sweep(
          subject,
          files(30, (i) => file(`src/f${i}.ts`, 1, 0)),
        ).isSweep,
      ).toBe(false);
    },
  );

  test('only counted files are tallied', () => {
    const list = files(20, (i) => file(`deps${i}.lock`, 1, 0));
    expect(sweep('prettier', list).isSweep).toBe(false);
    const mixed = [...files(19, (i) => file(`src/f${i}.ts`, 1, 0)), file('x.lock', 1, 0)];
    expect(sweep('prettier', mixed).isSweep).toBe(false);
  });
});

describe('S3 shape', () => {
  // 50 files x (a=20, d=20) = 2000 lines, all balanced.
  const balanced = (i: number) => file(`src/f${i}.ts`, 20, 20);

  test('at thresholds: 50 files, 2000 lines, 100% balanced', () => {
    expect(sweep('misc', files(50, balanced))).toEqual({ isSweep: true, reason: 'shape' });
  });
  test('49 files is not a sweep', () => {
    expect(
      sweep(
        'misc',
        files(49, (i) => file(`src/f${i}.ts`, 21, 21)),
      ).isSweep,
    ).toBe(false);
  });
  test('1999 lines is not a sweep', () => {
    const list = files(50, (i) => (i === 0 ? file('src/f0.ts', 20, 19) : balanced(i)));
    expect(sweep('misc', list).isSweep).toBe(false);
  });
  test('2000 lines but via 1999+1 is a sweep', () => {
    const list = files(50, (i) => (i === 0 ? file('src/f0.ts', 20, 20) : balanced(i)));
    expect(sweep('misc', list).isSweep).toBe(true);
  });
  test('80% balanced is enough, below is not', () => {
    const ok = files(50, (i) =>
      i < 10 ? file(`src/f${i}.ts`, 40, 0) : file(`src/f${i}.ts`, 20, 20),
    );
    expect(sweep('misc', ok).isSweep).toBe(true);
    const bad = files(50, (i) =>
      i < 11 ? file(`src/f${i}.ts`, 40, 0) : file(`src/f${i}.ts`, 20, 20),
    );
    expect(sweep('misc', bad).isSweep).toBe(false);
  });
  test('uncounted files neither count nor dilute', () => {
    const list = [...files(50, balanced), ...files(100, (i) => file(`x${i}.lock`, 500, 0))];
    expect(sweep('misc', list).isSweep).toBe(true);
  });

  describe('balanced definition', () => {
    // 50 files, each pair (a, d) tested in isolation by filling the other 49 with balanced files
    test.each([
      [100, 90, true], // diff 10 <= max(2, 10)
      [100, 89, false], // diff 11 > 10
      [10, 8, true], // diff 2 <= max(2, 1)
      [10, 7, false], // diff 3 > 2
      [5, 0, false], // zero deletions
      [0, 5, false], // zero additions
      [1, 3, true],
    ])('a=%i d=%i balanced=%s', (a, d, isBalanced) => {
      // 39 balanced + 10 unbalanced + the target: the target decides 40/50 (80%) vs 39/50.
      const list = files(50, (i) => {
        if (i < 39) return file(`src/f${i}.ts`, 40, 40);
        if (i === 39) return file('src/target.ts', a, d);
        return file(`src/u${i}.ts`, 40, 0);
      });
      expect(sweep('misc', list).isSweep).toBe(isBalanced);
    });
  });

  test('null (binary) counts as zero lines', () => {
    const list = [
      ...files(50, balanced),
      { path: 'src/b.ts', oldPath: null, additions: null, deletions: null },
    ];
    expect(sweep('misc', list).isSweep).toBe(true);
  });
});

describe('versions', () => {
  test('SWEEP_VERSION', () => expect(SWEEP_VERSION).toBe(1));
});

describe('isOutlier', () => {
  test.each([
    ['source', 5000, 0, false],
    ['source', 5001, 0, true],
    ['source', 0, 5000, false],
    ['source', 0, 5001, true],
    ['test', 6000, 0, true],
    ['docs', 6000, 0, true],
    ['config', 0, 6000, true],
    ['generated', 6000, 0, false],
    ['vendored', 6000, 0, false],
    ['lockfile', 60000, 0, false],
    ['binary', null, null, false],
    ['source', null, null, false],
  ] as const)('%s +%s -%s -> %s', (fileClass, additions, deletions, expected) => {
    expect(isOutlier({ fileClass, additions, deletions })).toBe(expected);
  });
  test('threshold constant', () => expect(OUTLIER_LINE_THRESHOLD).toBe(5000));
});
