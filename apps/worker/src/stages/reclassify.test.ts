import { CLASSIFIER_VERSION, SWEEP_VERSION } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import {
  type CurrentClassification,
  reclassifyScope,
  type StoredClassification,
} from './reclassify';

const stored: StoredClassification = {
  classifierVersion: CLASSIFIER_VERSION,
  sweepVersion: SWEEP_VERSION,
  gitattributesHash: 'attrs',
  blameIgnoreHash: 'ignore',
  classifyPathsHash: 'paths',
};

const current: CurrentClassification = {
  gitattributesHash: 'attrs',
  blameIgnoreHash: 'ignore',
  classifyPathsHash: 'paths',
  generatedPaths: new Set(['gen.ts']),
  binaryPaths: new Set(['bin.dat']),
  ignoreRevs: new Set(['a'.repeat(40)]),
};

describe('reclassifyScope', () => {
  test('nothing changed: nothing to do', () => {
    expect(reclassifyScope(stored, current)).toEqual({ kind: 'none' });
  });

  test.each([
    ['the classifier version', { classifierVersion: CLASSIFIER_VERSION - 1 }],
    ['the sweep version', { sweepVersion: SWEEP_VERSION - 1 }],
    ['.gitattributes', { gitattributesHash: 'old' }],
    ['a classifier version that was never stored', { classifierVersion: null }],
  ])('a changed %s reclassifies every stored commit', (_label, over) => {
    expect(reclassifyScope({ ...stored, ...over }, current)).toEqual({ kind: 'all' });
  });

  test('a changed ignore list looks at the commits it names and the sweeps it used to name', () => {
    expect(reclassifyScope({ ...stored, blameIgnoreHash: 'old' }, current)).toEqual({
      kind: 'partial',
      ignoreRevs: ['a'.repeat(40)],
      paths: null,
    });
  });

  test('changed generated or binary HEAD paths look at the files at those paths and at files classed from them', () => {
    expect(reclassifyScope({ ...stored, classifyPathsHash: 'old' }, current)).toEqual({
      kind: 'partial',
      ignoreRevs: null,
      paths: ['gen.ts', 'bin.dat'],
    });
    // Data from before the hash existed counts as changed.
    expect(reclassifyScope({ ...stored, classifyPathsHash: null }, current).kind).toBe('partial');
  });

  test('both can change at once, and .gitattributes beats both', () => {
    const both = { ...stored, blameIgnoreHash: 'old', classifyPathsHash: 'old' };
    expect(reclassifyScope(both, current)).toMatchObject({ kind: 'partial' });
    expect(reclassifyScope({ ...both, gitattributesHash: 'old' }, current)).toEqual({
      kind: 'all',
    });
  });
});
