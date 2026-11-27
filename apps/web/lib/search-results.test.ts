import type { CommandSearchResult } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { toSearchGroups } from './search-results';

const repoResult: CommandSearchResult = {
  scope: 'repo',
  repo: { owner: 'demo', name: 'shiplog-demo' },
  people: [
    {
      personId: 1,
      identity: 'ada-l',
      displayName: 'Ada Lovelace',
      isBot: false,
      isUnlinked: false,
    },
    { personId: 2, identity: '~2', displayName: 'Unlinked', isBot: false, isUnlinked: true },
    {
      personId: 3,
      identity: 'dependabot[bot]',
      displayName: 'dependabot[bot]',
      isBot: true,
      isUnlinked: false,
    },
  ],
  areas: [{ path: 'docs/100%', name: '100%', isModule: false }],
  prs: [{ number: 12, title: 'feat: <b>bold</b>', state: 'merged', isExact: true }],
};

describe('toSearchGroups', () => {
  test('inside a repository: people, areas and PRs with links built by lib/urls', () => {
    const groups = toSearchGroups(repoResult, { range: '6m', numeric: false });
    expect(groups.map((group) => group.id)).toEqual(['people', 'areas', 'prs']);
    expect(groups[0]?.items.map((item) => [item.href, item.detail])).toEqual([
      ['/r/demo/shiplog-demo/people/ada-l?range=6m', '@ada-l'],
      ['/r/demo/shiplog-demo/people/~2?range=6m', 'No GitHub account'],
      ['/r/demo/shiplog-demo/people/dependabot%5Bbot%5D?range=6m', 'Bot'],
    ]);
    // A path with a percent sign is encoded, so it round-trips.
    expect(groups[1]?.items[0]?.href).toBe('/r/demo/shiplog-demo/areas/docs/100%25?range=6m');
    expect(groups[2]?.items[0]?.href).toBe('/r/demo/shiplog-demo/prs/12');
  });

  test('a number puts pull requests first', () => {
    const groups = toSearchGroups(repoResult, { range: 'all', numeric: true });
    expect(groups.map((group) => group.id)).toEqual(['prs', 'people', 'areas']);
  });

  test('labels stay plain text', () => {
    const groups = toSearchGroups(repoResult, { range: 'all', numeric: false });
    expect(groups[2]?.items[0]?.label).toBe('#12 feat: <b>bold</b>');
  });

  test('empty groups are left out', () => {
    expect(
      toSearchGroups(
        { scope: 'repo', repo: { owner: 'a', name: 'b' }, people: [], areas: [], prs: [] },
        { range: 'all', numeric: false },
      ),
    ).toEqual([]);
  });

  test('elsewhere: repositories point at their dashboards and people at their profiles', () => {
    const groups = toSearchGroups(
      {
        scope: 'global',
        repos: [{ owner: 'demo', name: 'shiplog-demo', description: 'A demo' }],
        people: [{ identity: 'ada-l', displayName: 'Ada Lovelace' }],
      },
      { range: '6m', numeric: false },
    );
    // A person found outside a repository opens their cross-repository profile.
    expect(groups.map((group) => [group.id, group.items[0]?.href])).toEqual([
      ['repos', '/r/demo/shiplog-demo'],
      ['people', '/u/ada-l'],
    ]);
    expect(groups[1]?.items[0]?.detail).toBe('@ada-l');
  });
});
