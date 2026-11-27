import { describe, expect, test } from 'vitest';
import {
  isNumberQuery,
  isOpenShortcut,
  isSearchable,
  matchActions,
  rangeOfQuery,
  scopeOfPath,
  staticActions,
} from './command-menu';

describe('scopeOfPath', () => {
  test('finds the repository of a repository page, decoded', () => {
    expect(scopeOfPath('/r/demo/shiplog-demo')).toEqual({ owner: 'demo', name: 'shiplog-demo' });
    expect(scopeOfPath('/r/demo/shiplog-demo/areas/docs/100%25')).toEqual({
      owner: 'demo',
      name: 'shiplog-demo',
    });
    expect(scopeOfPath('/r/a%20b/c/people/x')).toEqual({ owner: 'a b', name: 'c' });
  });

  test('is null outside a repository and for a broken escape', () => {
    expect(scopeOfPath('/')).toBeNull();
    expect(scopeOfPath('/methodology')).toBeNull();
    expect(scopeOfPath('/r/demo')).toBeNull();
    expect(scopeOfPath('/r/%E0%A4%A/x')).toBeNull();
  });
});

describe('queries', () => {
  test('a number names a PR, with or without the hash', () => {
    expect(isNumberQuery('#123')).toBe(true);
    expect(isNumberQuery(' 45 ')).toBe(true);
    expect(isNumberQuery('#12a')).toBe(false);
    expect(isNumberQuery('')).toBe(false);
  });

  test('a query is searchable from two characters, or as a number', () => {
    expect(isSearchable('a')).toBe(false);
    expect(isSearchable('ab')).toBe(true);
    expect(isSearchable('#7')).toBe(true);
    expect(isSearchable('  ')).toBe(false);
  });

  test('the range of the page is kept only when valid', () => {
    expect(rangeOfQuery('?range=6m&tab=prs')).toBe('6m');
    expect(rangeOfQuery('?range=nope')).toBe('all');
    expect(rangeOfQuery('')).toBe('all');
  });
});

describe('static actions', () => {
  test('inside a repository there are two more', () => {
    expect(staticActions(null).map((action) => action.id)).toEqual([
      'theme',
      'copy-link',
      'methodology',
    ]);
    expect(staticActions({ owner: 'a', name: 'b' }).map((action) => action.id)).toEqual([
      'dashboard',
      'people',
      'theme',
      'copy-link',
      'methodology',
    ]);
  });

  test('matching is by label text', () => {
    const actions = staticActions(null);
    expect(matchActions(actions, '').length).toBe(3);
    expect(matchActions(actions, 'THEME').map((action) => action.id)).toEqual(['theme']);
    expect(matchActions(actions, 'zzz')).toEqual([]);
  });
});

describe('isOpenShortcut', () => {
  const key = { key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  test('Cmd+K and Ctrl+K open it; other combinations do not', () => {
    expect(isOpenShortcut({ ...key, metaKey: true })).toBe(true);
    expect(isOpenShortcut({ ...key, ctrlKey: true, key: 'K' })).toBe(true);
    expect(isOpenShortcut(key)).toBe(false);
    expect(isOpenShortcut({ ...key, ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isOpenShortcut({ ...key, metaKey: true, key: 'j' })).toBe(false);
  });
});
