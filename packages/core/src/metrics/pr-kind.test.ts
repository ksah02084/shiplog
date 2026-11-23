import { describe, expect, test } from 'vitest';
import { classifyPrKind, kindOfLabel, normalizeLabel } from './pr-kind';

describe('classifyPrKind', () => {
  test.each([
    ['feat: add x', 'feat'],
    ['fix(api): y', 'fix'],
    ['Fix!: shouting', 'fix'],
    ['refactor(core)!: z', 'refactor'],
    ['perf: faster', 'perf'],
    ['test: cover', 'test'],
    ['tests: cover more', 'test'],
    ['docs: readme', 'docs'],
    ['chore: bump', 'chore'],
    ['build: tooling', 'chore'],
    ['ci: pipeline', 'chore'],
    ['style: format', 'chore'],
    ['revert: undo', 'chore'],
  ] as const)('conventional title %j is %s', (title, kind) => {
    expect(classifyPrKind({ title, labels: [] })).toEqual({ kind, source: 'conventional_title' });
  });

  test('a conventional title beats labels', () => {
    expect(classifyPrKind({ title: 'docs: x', labels: ['bug'] })).toEqual({
      kind: 'docs',
      source: 'conventional_title',
    });
  });

  test('an unknown conventional type falls through to labels, then to other', () => {
    expect(classifyPrKind({ title: 'wip: x', labels: ['bug'] })).toEqual({
      kind: 'fix',
      source: 'label',
    });
    expect(classifyPrKind({ title: 'wip: x', labels: [] })).toEqual({
      kind: 'other',
      source: 'none',
    });
  });

  test.each([
    [['bug'], 'fix'],
    [['type: bugfix'], 'fix'],
    [['kind/feature'], 'feat'],
    [['kind:enhancement'], 'feat'],
    [['Type/Performance'], 'perf'],
    [['tech debt'], 'refactor'],
    [['Documentation'], 'docs'],
    [['testing'], 'test'],
    [['dependencies'], 'chore'],
    [['release'], 'chore'],
  ] as const)('labels %j give %s', (labels, kind) => {
    expect(classifyPrKind({ title: 'Update things', labels })).toEqual({ kind, source: 'label' });
  });

  test('label kinds have a fixed precedence regardless of label order', () => {
    expect(classifyPrKind({ title: 't', labels: ['feature', 'bug'] }).kind).toBe('fix');
    expect(classifyPrKind({ title: 't', labels: ['chore', 'documentation'] }).kind).toBe('docs');
    expect(classifyPrKind({ title: 't', labels: ['documentation', 'feature'] }).kind).toBe('feat');
  });

  test('unrelated labels and titles give other', () => {
    expect(classifyPrKind({ title: 'Update thing', labels: ['needs-review', 'p1'] })).toEqual({
      kind: 'other',
      source: 'none',
    });
  });
});

describe('labels', () => {
  test('normalizeLabel lowercases and strips type/kind prefixes', () => {
    expect(normalizeLabel(' Type: Bug ')).toBe('bug');
    expect(normalizeLabel('kind/feature')).toBe('feature');
    expect(normalizeLabel('area/docs')).toBe('area/docs');
  });

  test('kindOfLabel', () => {
    expect(kindOfLabel('type/bug')).toBe('fix');
    expect(kindOfLabel('backend')).toBeNull();
  });
});
