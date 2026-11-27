// @vitest-environment jsdom
import type { PersonRow, PersonSlot } from '@shiplog/db/read';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DASHBOARD_COLUMNS } from './people-columns';
import { PeopleTable } from './people-table';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

const person = (over: Partial<PersonRow>): PersonRow => ({
  personId: 1,
  identity: 'ada',
  displayName: 'Ada',
  avatarUrl: null,
  isUnlinked: false,
  commits: 10,
  linesAdded: 1234,
  linesDeleted: 56,
  survivingLines: 100,
  survivalRate: 0.5,
  survivingShare: 0.004,
  prsMerged: 3,
  issuesClosed: 0,
  medianHoursToMerge: null,
  reviewsSubstantive: 2,
  reviewsApprovalOnly: 0,
  authorsReviewed: 1,
  firstResponses: 0,
  activeWeeks: 4,
  tenureDays: 30,
  lastActiveAt: new Date('2026-03-01T00:00:00Z'),
  ...over,
});

const slots: PersonSlot[] = [{ personId: 1, slot: 3, identity: 'ada', displayName: 'Ada' }];

function renderTable(
  range = 'all',
  sort: { key: 'prs_merged' | 'commits'; dir: 'asc' | 'desc' } = { key: 'prs_merged', dir: 'desc' },
) {
  render(
    <PeopleTable
      owner="acme"
      name="app"
      rows={[
        person({}),
        person({ personId: 2, identity: '~2', displayName: 'Cy', isUnlinked: true }),
      ]}
      slots={slots}
      range={range}
      columns={DASHBOARD_COLUMNS}
      sort={sort}
      sortHref={(key, dir) => `/r/acme/app?sort=${key}${dir ? `&dir=${dir}` : ''}`}
      caption="People"
      emptyText="Nobody"
    />,
  );
}

describe('PeopleTable', () => {
  test('every name is a link to the person page, unlinked people are badged', () => {
    renderTable();
    expect(screen.getByRole('link', { name: 'Ada' }).getAttribute('href')).toBe(
      '/r/acme/app/people/ada',
    );
    expect(screen.getByRole('link', { name: 'Cy' }).getAttribute('href')).toBe(
      '/r/acme/app/people/~2',
    );
    // The badge in the row, and a visible explanation (a tooltip alone is hover-only).
    expect(screen.getAllByText('Unlinked')).toHaveLength(2);
    expect(screen.getByText(/add a \.mailmap entry to merge identities/)).toBeTruthy();
    // Long names are truncated on a phone, with the full name in a title.
    expect(screen.getByTitle('Ada').className).toContain('truncate');
  });

  test('people with a chart colour carry their slot, others do not', () => {
    renderTable();
    const rows = screen.getAllByRole('row');
    expect(rows[1]?.querySelector('[data-slot="3"]')).not.toBeNull();
    expect(rows[2]?.querySelector('[data-slot]')).toBeNull();
  });

  test('headers sort by link: the active column reverses, others start in their natural direction', () => {
    renderTable();
    const header = (name: RegExp) => screen.getByRole('columnheader', { name });
    expect(header(/PRs merged/).getAttribute('aria-sort')).toBe('descending');
    expect(header(/Commits/).getAttribute('aria-sort')).toBe('none');
    expect(
      within(header(/PRs merged/))
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/r/acme/app?sort=prs_merged&dir=asc');
    expect(
      within(header(/Commits/))
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/r/acme/app?sort=commits');
    expect(
      within(header(/Person/))
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/r/acme/app?sort=name');
  });

  test('numbers are exact and tabular; small shares keep a decimal', () => {
    renderTable();
    expect(screen.getAllByText(/\+1,234/)).toHaveLength(2);
    expect(screen.getAllByText('0.4%')).toHaveLength(2);
  });

  test('a range explains which columns it does not move', () => {
    renderTable('90d');
    expect(screen.getByText(/snapshot of the code at HEAD/)).toBeTruthy();
    expect(screen.getByText(/cover the whole history/)).toBeTruthy();
  });

  test('without a range the snapshot is still explained, the all-time columns are not', () => {
    renderTable('all');
    expect(screen.getByText(/snapshot of the code at HEAD/)).toBeTruthy();
    expect(screen.queryByText(/cover the whole history/)).toBeNull();
  });
});
