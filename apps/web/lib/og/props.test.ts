import type { Profile, ProofCard, RunInfo } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { personImageProps, profileImageProps, repoImageProps, repoLabel } from './props';

const RUN = { finishedAt: new Date('2026-03-02T12:00:00Z') } as RunInfo;

function card(over: Partial<ProofCard['person']> = {}): ProofCard {
  return {
    run: RUN,
    person: {
      personId: 7,
      identity: 'ada-l',
      login: 'ada-l',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
      kind: 'user',
      isBot: false,
      ...over,
    },
    period: { first: new Date('2025-09-01T00:00:00Z'), last: new Date('2026-02-23T00:00:00Z') },
    topAreas: [
      { path: 'apps/web', name: 'web', survivingLines: 900, share: 0.4 },
      { path: '', name: '(root)', survivingLines: 100, share: 0.1 },
    ],
    facts: {
      prsMerged: 16,
      prsByKind: [{ kind: 'feat', count: 16 }],
      reviewsSubstantive: 10,
      issuesClosed: 3,
      survivingShare: 0.2512,
      activeWeeks: 23,
    },
    narrative: {
      headline: { text: 'Generated headline', prs: [1] },
      themes: [],
      notable: [],
      promptVersion: 'person-narrative@1',
      provider: 'seed',
      model: 'm',
      servedModel: null,
      claimsTotal: 1,
      claimsDropped: 0,
      generatedAt: new Date('2026-03-02T11:00:00Z'),
    },
  };
}

describe('personImageProps', () => {
  test('carries the labeled facts of UI 4.9 and nothing computed from them', () => {
    const props = personImageProps(card(), { owner: 'demo', name: 'shiplog-demo' });
    expect(props.facts).toEqual([
      { label: 'PRs merged', value: '16' },
      { label: 'Substantive reviews', value: '10' },
      { label: 'Share of current code', value: '25%', note: 'as of HEAD' },
      { label: 'Active weeks', value: '23' },
    ]);
    expect(props.repo).toBe('demo/shiplog-demo');
    expect(props.period).toBe('Sep 1, 2025 – Feb 23, 2026');
    expect(props.areas).toEqual(['apps/web', '(root)']);
    expect(props.asOf).toBe('Mar 2, 2026');
  });

  test('never draws generated text', () => {
    const props = personImageProps(card(), { owner: 'demo', name: 'shiplog-demo' });
    expect(JSON.stringify(props)).not.toContain('Generated headline');
  });

  test('keeps untrusted strings short and drawable', () => {
    const props = personImageProps(
      card({ displayName: `Evil ${'N'.repeat(200)}`, login: `${'l'.repeat(120)}` }),
      { owner: 'o'.repeat(60), name: 'repo \u{1F680}' },
    );
    expect([...props.name].length).toBeLessThanOrEqual(30);
    expect([...(props.login ?? '')].length).toBeLessThanOrEqual(30);
    expect([...props.repo].length).toBeLessThanOrEqual(46);
    expect(props.repo).not.toContain('\u{1F680}');
  });

  test('draws the login for a name with any character the fonts lack, and never alters a letter', () => {
    expect(personImageProps(card({ displayName: '李雷' }), repoOf()).name).toBe('ada-l');
    expect(personImageProps(card({ displayName: 'José 山田' }), repoOf()).name).toBe('ada-l');
    expect(personImageProps(card({ displayName: 'José' }), repoOf()).name).toBe('José');
  });

  test('a user without a login has no @ line, and a neutral name when the name cannot be drawn', () => {
    const props = personImageProps(
      card({ login: null, identity: '~7', displayName: '李雷' }),
      repoOf(),
    );
    expect(props.login).toBeNull();
    expect(props.name).toBe('Contributor');
  });

  test('leaves out an area whose path cannot be drawn exactly', () => {
    const c = card();
    c.topAreas = [
      { path: 'docs/日本語', name: 'x', survivingLines: 5, share: 0.1 },
      { path: 'apps/web', name: 'web', survivingLines: 4, share: 0.1 },
    ];
    expect(personImageProps(c, repoOf()).areas).toEqual(['apps/web']);
  });
});

function repoOf() {
  return { owner: 'demo', name: 'x' };
}

describe('repoImageProps', () => {
  test('labels the figures from the registry and truncates the description', () => {
    const props = repoImageProps(
      { owner: 'demo', name: 'shiplog-demo', description: 'd '.repeat(200) },
      {
        asOf: new Date('2026-03-02T12:00:00Z'),
        contributors: 11,
        prsMerged: 95,
        commits: 438,
        firstCommitAt: new Date('2025-09-01T00:00:00Z'),
        lastCommitAt: null,
      },
    );
    expect(props.facts.map((fact) => fact.label)).toEqual([
      'Contributors',
      'PRs merged',
      'Commits',
      'Active since',
    ]);
    expect(props.facts[3]?.value).toBe('2025');
    expect([...props.description].length).toBeLessThanOrEqual(110);
  });

  test('a repository without commits has no year', () => {
    const props = repoImageProps(
      { owner: 'a', name: 'b', description: null },
      {
        asOf: new Date(),
        contributors: 0,
        prsMerged: 0,
        commits: 0,
        firstCommitAt: null,
        lastCommitAt: null,
      },
    );
    expect(props.facts[3]?.value).toBe('—');
    expect(props.description).toBe('');
  });
});

describe('profileImageProps', () => {
  const profile = (repos: number): Profile => ({
    person: {
      personId: 7,
      identity: 'ada-l',
      login: 'ada-l',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
      kind: 'user',
      isBot: false,
    },
    range: 'all',
    repos: Array.from({ length: repos }, (_, index) => ({
      owner: 'demo',
      name: `repo-${index}`,
      description: null,
      asOf: new Date(),
      firstContributionAt: new Date(),
      lastContributionAt: new Date(),
      prsMerged: 1,
      reviewsSubstantive: 1,
      issuesClosed: 0,
      survivingShare: 0.5,
      ownershipSampledCoverage: null,
    })),
    totals: { repositories: repos, prsMerged: 20, reviewsSubstantive: 13, issuesClosed: 4 },
    period: { first: new Date('2025-09-01T00:00:00Z'), last: new Date('2026-02-23T00:00:00Z') },
    truncated: false,
  });

  test('labels the totals "Sum across N repositories" and sums only counts', () => {
    const props = profileImageProps(profile(2));
    expect(props.totalsLabel).toBe('Sum across 2 repositories');
    expect(props.facts.map((fact) => fact.label)).toEqual([
      'PRs merged',
      'Substantive reviews',
      'Issues closed via PRs',
    ]);
    expect(profileImageProps(profile(1)).totalsLabel).toBe('Sum across 1 repository');
  });

  test('names at most four repositories and counts the rest', () => {
    const props = profileImageProps(profile(7));
    expect(props.repos).toHaveLength(4);
    expect(props.moreRepos).toBe(3);
  });
});

describe('repoLabel', () => {
  test('joins owner and name', () => {
    expect(repoLabel('demo', 'app')).toBe('demo/app');
  });
});
