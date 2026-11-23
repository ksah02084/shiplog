import { describe, expect, test } from 'vitest';
import { addRepoWeeklyEvents, contributorsByWeek, createRepoWeekly } from './repo-weekly';

const at = (iso: string) => Date.parse(iso);

describe('createRepoWeekly', () => {
  test('buckets by ISO week, orders by week and carries contributors', () => {
    const weekly = createRepoWeekly();
    weekly.add(at('2026-01-07T10:00:00Z'), 'commits', 1);
    weekly.add(at('2026-01-11T23:59:00Z'), 'commits', 2); // Sunday, still the week of Jan 5
    weekly.add(at('2026-01-12T00:00:00Z'), 'prsMerged', 1); // Monday: next week
    weekly.add(at('2025-12-30T10:00:00Z'), 'linesAddedEffective', 12.5);
    expect(weekly.rows(new Map([['2026-01-05', 3]]))).toEqual([
      {
        week: '2025-12-29',
        contributors: 0,
        commits: 0,
        prsMerged: 0,
        linesAddedEffective: 12.5,
        linesDeletedEffective: 0,
        issuesClosed: 0,
        reviewsSubstantive: 0,
      },
      {
        week: '2026-01-05',
        contributors: 3,
        commits: 3,
        prsMerged: 0,
        linesAddedEffective: 0,
        linesDeletedEffective: 0,
        issuesClosed: 0,
        reviewsSubstantive: 0,
      },
      {
        week: '2026-01-12',
        contributors: 0,
        commits: 0,
        prsMerged: 1,
        linesAddedEffective: 0,
        linesDeletedEffective: 0,
        issuesClosed: 0,
        reviewsSubstantive: 0,
      },
    ]);
  });

  test('a week with only contributors still has a row; an all-zero week has none', () => {
    const weekly = createRepoWeekly();
    weekly.add(at('2026-01-07T10:00:00Z'), 'commits', 0);
    const rows = weekly.rows(new Map([['2026-02-02', 1]]));
    expect(rows.map((row) => row.week)).toEqual(['2026-02-02']);
  });
});

describe('addRepoWeeklyEvents', () => {
  const isBot = (personId: number) => personId === 9;

  test('counts a PR with a human credit, an issue once, and human substantive reviews', () => {
    const weekly = createRepoWeekly();
    addRepoWeeklyEvents(weekly, {
      mergedPrs: [
        { mergedAt: at('2026-01-07T10:00:00Z'), credits: [1, 9] },
        { mergedAt: at('2026-01-08T10:00:00Z'), credits: [9] }, // bot only: not a PR of the repo
      ],
      issueCredits: [
        { personId: 1, issueNumber: 5, mergedAt: at('2026-01-14T10:00:00Z') },
        { personId: 2, issueNumber: 5, mergedAt: at('2026-01-07T10:00:00Z') },
        { personId: 9, issueNumber: 6, mergedAt: at('2026-01-07T10:00:00Z') },
      ],
      reviewEvents: [
        { personId: 1, kind: 'substantive', at: at('2026-01-07T10:00:00Z') },
        { personId: 1, kind: 'approval_only', at: at('2026-01-07T10:00:00Z') },
        { personId: 9, kind: 'substantive', at: at('2026-01-07T10:00:00Z') },
      ],
      isBot,
    });
    const [row] = weekly.rows(new Map());
    // Issue 5 is counted once, in the week of its earliest PR; issue 6 only has a bot credit.
    expect(row).toMatchObject({
      week: '2026-01-05',
      prsMerged: 1,
      issuesClosed: 1,
      reviewsSubstantive: 1,
    });
  });
});

describe('contributorsByWeek', () => {
  test('counts distinct non-bot people with a row in the week', () => {
    const counts = contributorsByWeek(
      [
        { personId: 1, week: '2026-01-05' },
        { personId: 2, week: '2026-01-05' },
        { personId: 9, week: '2026-01-05' },
        { personId: 1, week: '2026-01-12' },
      ],
      (personId) => personId === 9,
    );
    expect([...counts]).toEqual([
      ['2026-01-05', 2],
      ['2026-01-12', 1],
    ]);
  });
});
