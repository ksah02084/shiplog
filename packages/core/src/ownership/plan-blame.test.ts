import { describe, expect, test } from 'vitest';
import { blameVersion } from './blame-version';
import { extrapolate } from './extrapolate';
import { type BlameCandidate, planBlame } from './plan-blame';

const file = (path: string, lines: number, moduleId = 0): BlameCandidate => ({
  path,
  lines,
  moduleId,
});

describe('planBlame', () => {
  test('blames everything within the caps', () => {
    const files = [file('a', 10), file('b', 20)];
    const plan = planBlame(files, { maxFiles: 2, maxLines: 30 }, 'run');
    expect(plan.method).toBe('full');
    expect(plan.files).toEqual(files);
  });

  const many = Array.from({ length: 40 }, (_, i) =>
    file(`m${i % 4}/f${i}.ts`, 10 + (i % 7), i % 4),
  );

  test('samples when over the file cap, never exceeding the caps', () => {
    const plan = planBlame(many, { maxFiles: 12, maxLines: 10_000 }, 'run-1');
    expect(plan.method).toBe('sampled');
    expect(plan.files).toHaveLength(12);
    expect(new Set(plan.files.map((f) => f.path)).size).toBe(12);
  });

  test('samples when over the line cap, staying within it', () => {
    const total = many.reduce((sum, f) => sum + f.lines, 0);
    const maxLines = Math.floor(total / 3);
    const plan = planBlame(many, { maxFiles: 1000, maxLines }, 'run-1');
    expect(plan.method).toBe('sampled');
    const used = plan.files.reduce((sum, f) => sum + f.lines, 0);
    expect(used).toBeLessThanOrEqual(maxLines);
    expect(used).toBeGreaterThan(maxLines * 0.8);
  });

  test('takes the largest files first, up to half of the budget', () => {
    const plan = planBlame(many, { maxFiles: 10, maxLines: 100_000 }, 'run-1');
    const biggest = [...many].sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1));
    expect(plan.files.slice(0, 5)).toEqual(biggest.slice(0, 5));
  });

  test('is deterministic for a seed and varies with it', () => {
    const caps = { maxFiles: 12, maxLines: 10_000 };
    const first = planBlame(many, caps, 'run-1');
    expect(planBlame(many, caps, 'run-1')).toEqual(first);
    expect(
      planBlame([...many].reverse(), caps, 'run-1')
        .files.map((f) => f.path)
        .sort(),
    ).toEqual(first.files.map((f) => f.path).sort());
    expect(planBlame(many, caps, 'run-2').files.map((f) => f.path)).not.toEqual(
      first.files.map((f) => f.path),
    );
  });

  test('gives every module a share of the sample', () => {
    const plan = planBlame(many, { maxFiles: 12, maxLines: 10_000 }, 'run-1');
    const perModule = new Map<number, number>();
    for (const f of plan.files) perModule.set(f.moduleId, (perModule.get(f.moduleId) ?? 0) + 1);
    expect([...perModule.keys()].sort()).toEqual([0, 1, 2, 3]);
    for (const count of perModule.values()) expect(count).toBeGreaterThanOrEqual(2);
  });

  test('skips files that do not fit the line budget', () => {
    const files = [file('huge', 900), file('s1', 10), file('s2', 10), file('s3', 10)];
    const plan = planBlame(files, { maxFiles: 3, maxLines: 100 }, 'run');
    expect(plan.method).toBe('sampled');
    expect(plan.files.map((f) => f.path).sort()).toEqual(['s1', 's2', 's3']);
  });
});

describe('extrapolate', () => {
  test('scales a module by total over blamed lines; unblamed modules get 0', () => {
    const factors = extrapolate(
      new Map([
        [1, 100],
        [2, 40],
        [3, 25],
      ]),
      new Map([
        [1, 25],
        [2, 40],
      ]),
    );
    expect([...factors]).toEqual([
      [1, 4],
      [2, 1],
      [3, 0],
    ]);
  });
});

describe('blameVersion', () => {
  const base = {
    flags: ['-w', '-M', '-C'],
    sweepVersion: 1,
    classifierVersion: 1,
    gitattributesHash: 'attrs',
    headIgnoreRevs: new Set(['a', 'b']),
  };

  test('is stable and independent of set order', () => {
    expect(blameVersion(base)).toBe(blameVersion({ ...base, headIgnoreRevs: new Set(['b', 'a']) }));
    expect(blameVersion(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  test.each([
    ['another ignore-revs set', { headIgnoreRevs: new Set(['a']) }],
    ['another flag set', { flags: ['-w', '-M'] }],
    ['another sweep version', { sweepVersion: 2 }],
    ['another classifier version', { classifierVersion: 2 }],
    ['other gitattributes', { gitattributesHash: 'other' }],
  ])('changes with %s', (_name, change) => {
    expect(blameVersion({ ...base, ...change })).not.toBe(blameVersion(base));
  });
});
