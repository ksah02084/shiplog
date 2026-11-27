// @vitest-environment jsdom
import type { Profile } from '@shiplog/db/read';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { RepoCards, Totals } from './repo-cards';

afterEach(cleanup);

function repo(
  name: string,
  over: Partial<Profile['repos'][number]> = {},
): Profile['repos'][number] {
  return {
    owner: 'demo',
    name,
    description: null,
    asOf: new Date('2026-03-02T12:00:00Z'),
    firstContributionAt: new Date('2025-09-01T00:00:00Z'),
    lastContributionAt: new Date('2026-02-23T00:00:00Z'),
    prsMerged: 16,
    reviewsSubstantive: 10,
    issuesClosed: 3,
    survivingShare: 0.25,
    ownershipSampledCoverage: null,
    ...over,
  };
}

function profile(over: Partial<Profile> = {}): Profile {
  const repos = [
    repo('app'),
    repo('docs', { prsMerged: 4, reviewsSubstantive: 3, issuesClosed: 1 }),
  ];
  return {
    person: {
      personId: 1,
      identity: 'ada-l',
      login: 'ada-l',
      displayName: 'Ada',
      avatarUrl: null,
      kind: 'user',
      isBot: false,
    },
    range: 'all',
    repos,
    totals: { repositories: 2, prsMerged: 20, reviewsSubstantive: 13, issuesClosed: 4 },
    period: { first: new Date('2025-09-01T00:00:00Z'), last: new Date('2026-02-23T00:00:00Z') },
    truncated: false,
    ...over,
  };
}

describe('Totals', () => {
  test('is labeled "Sum across N repositories" and holds only additive counts', () => {
    render(<Totals profile={profile()} />);
    const region = screen.getByRole('region', { name: /Sum across 2 repositories/ });
    expect(within(region).getByText('PRs merged')).toBeTruthy();
    expect(within(region).getByText('Substantive reviews')).toBeTruthy();
    expect(within(region).getByText('Issues closed via PRs')).toBeTruthy();
    expect(within(region).queryByText('Share of current code')).toBeNull();
    expect(within(region).queryByText('Active weeks')).toBeNull();
  });

  test('uses the singular for one repository, and is absent for none', () => {
    render(
      <Totals
        profile={profile({
          totals: { repositories: 1, prsMerged: 1, reviewsSubstantive: 0, issuesClosed: 0 },
        })}
      />,
    );
    expect(screen.getByRole('region', { name: 'Sum across 1 repository' })).toBeTruthy();
    cleanup();
    const { container } = render(
      <Totals
        profile={profile({
          repos: [],
          totals: { repositories: 0, prsMerged: 0, reviewsSubstantive: 0, issuesClosed: 0 },
        })}
      />,
    );
    expect(container.textContent).toBe('');
  });

  test('says when only the most recent repositories are listed', () => {
    render(<Totals profile={profile({ truncated: true })} />);
    expect(screen.getByText(/most recently active repositories/)).toBeTruthy();
  });
});

describe('RepoCards', () => {
  test('one card per repository with links to the dashboard, the person page and the proof card', () => {
    render(<RepoCards profile={profile()} />);
    const cards = within(screen.getByRole('list', { name: 'Repositories' })).getAllByRole(
      'listitem',
    );
    expect(cards).toHaveLength(2);
    const hrefs = within(cards[0] as HTMLElement)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/r/demo/app', '/r/demo/app/people/ada-l', '/u/ada-l/r/demo/app']);
  });

  test('keeps the range on the person page link and says the share is not ranged', () => {
    render(<RepoCards profile={profile({ range: '12m' })} />);
    expect(
      screen.getAllByRole('link', { name: /Full profile in app/ })[0]?.getAttribute('href'),
    ).toBe('/r/demo/app/people/ada-l?range=12m');
    expect(
      screen.getAllByText(/the share of current code is not affected by the range/).length,
    ).toBe(2);
  });

  test('shows the HEAD badge and the sampled notice only where ownership was sampled', () => {
    render(
      <RepoCards
        profile={profile({
          repos: [repo('app', { ownershipSampledCoverage: 0.64 }), repo('docs')],
        })}
      />,
    );
    expect(screen.getAllByText('As of HEAD')).toHaveLength(2);
    expect(screen.getAllByText('Estimated from 64% of lines')).toHaveLength(1);
  });

  test('an empty range says so', () => {
    render(<RepoCards profile={profile({ repos: [], range: '90d' })} />);
    expect(screen.getByText(/No activity in Last 90 days in any public repository/)).toBeTruthy();
  });
});
