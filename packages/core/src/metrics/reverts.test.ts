import { describe, expect, test } from 'vitest';
import { computeRevertedShas } from './reverts';

describe('computeRevertedShas', () => {
  test('no edges, nothing reverted', () => {
    expect(computeRevertedShas([])).toEqual(new Set());
  });

  test('a revert marks its target', () => {
    expect(computeRevertedShas([{ revert: 'r', target: 'a' }])).toEqual(new Set(['a']));
  });

  test('a revert that is itself reverted restores the original', () => {
    const edges = [
      { revert: 'r1', target: 'a' },
      { revert: 'r2', target: 'r1' },
    ];
    expect(computeRevertedShas(edges)).toEqual(new Set(['r1']));
  });

  test('chains alternate', () => {
    const edges = [
      { revert: 'r1', target: 'a' },
      { revert: 'r2', target: 'r1' },
      { revert: 'r3', target: 'r2' },
    ];
    expect(computeRevertedShas(edges)).toEqual(new Set(['a', 'r2']));
  });

  test('one live revert is enough when a target has several', () => {
    const edges = [
      { revert: 'r1', target: 'a' },
      { revert: 'r2', target: 'a' },
      { revert: 'r3', target: 'r1' },
    ];
    expect(computeRevertedShas(edges)).toEqual(new Set(['a', 'r1']));
  });

  test('a cycle in bad data terminates', () => {
    const edges = [
      { revert: 'x', target: 'y' },
      { revert: 'y', target: 'x' },
    ];
    expect(() => computeRevertedShas(edges)).not.toThrow();
  });
});
