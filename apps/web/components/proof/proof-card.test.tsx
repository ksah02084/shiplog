// @vitest-environment jsdom
import type { ProofCard } from '@shiplog/db/read';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ProofActions } from './proof-actions';
import { ProofCardView } from './proof-card';

afterEach(cleanup);

const NARRATIVE: NonNullable<ProofCard['narrative']> = {
  headline: { text: 'Shipped the activity strip.', prs: [12] },
  themes: [
    { title: 'Charts', description: 'Server-drawn charts.', prs: [12, 14] },
    { title: 'Docs', description: 'Kept the docs current.', prs: [20] },
  ],
  notable: [],
  promptVersion: 'person-narrative@1',
  provider: 'seed',
  model: 'm',
  servedModel: null,
  claimsTotal: 3,
  claimsDropped: 0,
  generatedAt: new Date('2026-03-02T11:00:00Z'),
};

function card(over: Partial<ProofCard> = {}, sampled = false): ProofCard {
  return {
    run: {
      id: 'run',
      repoId: 1,
      kind: 'full',
      status: 'ready',
      finishedAt: new Date('2026-03-02T12:00:00Z'),
      githubSyncedAt: null,
      headSha: 'a'.repeat(40),
      ownershipMethod: sampled ? 'sampled' : 'full',
      ownershipCoverage: sampled ? 0.64 : 1,
      llm: null,
      stages: [],
      warnings: [],
    },
    person: {
      personId: 1,
      identity: 'ada-l',
      login: 'ada-l',
      displayName: 'Ada <b>Lovelace</b>',
      avatarUrl: null,
      kind: 'user',
      isBot: false,
    },
    period: { first: new Date('2025-09-01T00:00:00Z'), last: new Date('2026-02-23T00:00:00Z') },
    topAreas: [{ path: 'apps/web', name: 'web', survivingLines: 900, share: 0.4 }],
    facts: {
      prsMerged: 16,
      prsByKind: [
        { kind: 'feat', count: 10 },
        { kind: 'fix', count: 6 },
      ],
      reviewsSubstantive: 10,
      issuesClosed: 3,
      survivingShare: 0.25,
      activeWeeks: 23,
    },
    narrative: null,
    ...over,
  };
}

const view = (c: ProofCard, isPrivate = false) =>
  render(
    <ProofCardView
      card={c}
      repo={{ owner: 'demo', name: 'shiplog-demo', isPrivate }}
      canonicalUrl="https://shiplog.example/u/ada-l/r/demo/shiplog-demo"
      methodologyUrl="https://shiplog.example/methodology"
      profileUrl="https://shiplog.example/r/demo/shiplog-demo/people/ada-l"
    />,
  );

describe('ProofCardView', () => {
  test('shows every fact of UI 4.9 under its registry label, and no composite figure', () => {
    view(card());
    const article = screen.getByRole('article');
    for (const label of [
      'PRs merged',
      'Substantive reviews',
      'Issues closed via PRs',
      'Share of current code',
      'Active weeks',
    ]) {
      expect(within(article).getByText(label)).toBeTruthy();
    }
    expect(within(article).getByRole('list', { name: 'Merged PRs by kind' })).toBeTruthy();
    expect(article.textContent).not.toMatch(/\b(score|rank|percentile)\b/i);
  });

  test('without a narrative there is no summary and no generated-text label', () => {
    view(card());
    expect(screen.queryByText('Auto-generated from PR history')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Summary' })).toBeNull();
  });

  test('with a narrative it is labeled, and every citation is a link to its pull request', () => {
    view(card({ narrative: NARRATIVE }));
    expect(screen.getByText('Auto-generated from PR history')).toBeTruthy();
    expect(screen.getByText('Shipped the activity strip.')).toBeTruthy();
    const hrefs = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'))
      .filter((href) => href?.includes('/prs/'));
    expect(hrefs).toEqual([
      '/r/demo/shiplog-demo/prs/12',
      '/r/demo/shiplog-demo/prs/12',
      '/r/demo/shiplog-demo/prs/14',
      '/r/demo/shiplog-demo/prs/20',
    ]);
  });

  test('names the repository, the areas and the canonical address as text and links', () => {
    view(card());
    expect(
      screen.getAllByRole('link', { name: 'demo/shiplog-demo' })[0]?.getAttribute('href'),
    ).toBe('/r/demo/shiplog-demo');
    expect(screen.getByRole('link', { name: 'apps/web' }).getAttribute('href')).toBe(
      '/r/demo/shiplog-demo/areas/apps/web',
    );
    const address = screen.getByRole('link', {
      name: 'https://shiplog.example/u/ada-l/r/demo/shiplog-demo',
    });
    expect(address.getAttribute('href')).toBe(
      'https://shiplog.example/u/ada-l/r/demo/shiplog-demo',
    );
    expect(
      screen.getByRole('link', { name: 'How these numbers are computed' }).getAttribute('href'),
    ).toBe('/methodology');
    expect(screen.getByText(/\(https:\/\/shiplog\.example\/methodology\)/)).toBeTruthy();
  });

  test('shows the HEAD badge on the snapshot figure and the sampled notice only when sampled', () => {
    view(card());
    expect(screen.getAllByText('As of HEAD').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Estimated from/)).toBeNull();
    cleanup();
    view(card({}, true));
    expect(screen.getByText('Estimated from 64% of lines')).toBeTruthy();
  });

  test('writes out the methodology and the full profile addresses for print', () => {
    view(card());
    expect(screen.getByText(/\(https:\/\/shiplog\.example\/methodology\)/)).toBeTruthy();
    expect(
      screen.getByText(/\(https:\/\/shiplog\.example\/r\/demo\/shiplog-demo\/people\/ada-l\)/),
    ).toBeTruthy();
  });

  test('a private repository says so in the header, a public one does not', () => {
    view(card(), true);
    expect(screen.getByText('Private repository')).toBeTruthy();
    cleanup();
    view(card());
    expect(screen.queryByText('Private repository')).toBeNull();
  });

  test('names at most four kinds and adds the rest up as other', () => {
    const kinds = ['feat', 'fix', 'refactor', 'chore', 'docs', 'perf', 'test', 'other'].map(
      (kind, index) => ({ kind, count: 8 - index }),
    );
    view(card({ facts: { ...card().facts, prsByKind: kinds, prsMerged: 36 } }));
    const list = screen.getByRole('list', { name: 'Merged PRs by kind' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(within(list).getByText('other').parentElement?.textContent).toContain('10');
  });

  test('the weeks figure is a plain number: the label already says weeks', () => {
    view(card());
    const label = screen.getByText('Active weeks');
    expect(label.closest('div')?.textContent).not.toMatch(/\bwk\b/);
  });

  test('draws a display name as text, never as markup', () => {
    view(card());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Ada <b>Lovelace</b>');
    expect(document.querySelector('h1 b')).toBeNull();
  });
});

describe('ProofActions', () => {
  test('a private repository says who can see the card', () => {
    render(
      <ProofActions
        canonicalUrl="https://x/u/a/r/o/n"
        imageHref={null}
        imageFilename="x.png"
        isPrivate
      />,
    );
    expect(screen.getByText('Visible to anyone who can reach this deployment.')).toBeTruthy();
    cleanup();
    render(
      <ProofActions canonicalUrl="https://x/u/a/r/o/n" imageHref="/i" imageFilename="x.png" />,
    );
    expect(screen.queryByText(/Visible to anyone/)).toBeNull();
  });

  test('offers the image download with a filename, unless the repository is private', () => {
    render(
      <ProofActions
        canonicalUrl="https://shiplog.example/u/a/r/o/n"
        imageHref="/u/a/r/o/n/opengraph-image"
        imageFilename="a-o-n-proof-card.png"
      />,
    );
    const link = screen.getByRole('link', { name: 'Download image' });
    expect(link.getAttribute('href')).toBe('/u/a/r/o/n/opengraph-image');
    expect(link.getAttribute('download')).toBe('a-o-n-proof-card.png');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    cleanup();
    render(
      <ProofActions
        canonicalUrl="https://shiplog.example/u/a/r/o/n"
        imageHref={null}
        imageFilename="x.png"
      />,
    );
    expect(screen.queryByRole('link', { name: 'Download image' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });
});
