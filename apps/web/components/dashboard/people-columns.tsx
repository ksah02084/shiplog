import type { MetricId } from '@shiplog/core';
import type { PeopleSort, PersonRow } from '@shiplog/db/read';
import type { ReactNode } from 'react';
import { formatDate, formatInteger, formatShare } from '../../lib/format';

/** How a column responds to the date range (METRICS 9). */
export type ColumnRange = 'additive' | 'snapshot' | 'all_time';

export interface PeopleColumn {
  sort: Exclude<PeopleSort, 'name'>;
  label: string;
  /** The registry metric behind the column, for its "how is this computed" drawer. */
  metricId: MetricId;
  range: ColumnRange;
  cell: (person: PersonRow) => ReactNode;
}

const dash = '—';

/** Every column the people tables can show, keyed by its sort key. Cells use exact integers. */
export const PEOPLE_COLUMNS: Record<Exclude<PeopleSort, 'name'>, PeopleColumn> = {
  prs_merged: {
    sort: 'prs_merged',
    label: 'PRs merged',
    metricId: 'prs_merged',
    range: 'additive',
    cell: (person) => formatInteger(person.prsMerged),
  },
  reviews_substantive: {
    sort: 'reviews_substantive',
    label: 'Substantive reviews',
    metricId: 'reviews_substantive',
    range: 'additive',
    cell: (person) => formatInteger(person.reviewsSubstantive),
  },
  commits: {
    sort: 'commits',
    label: 'Commits',
    metricId: 'commits',
    range: 'additive',
    cell: (person) => formatInteger(person.commits),
  },
  lines: {
    sort: 'lines',
    label: 'Effective lines',
    metricId: 'lines_added_effective',
    range: 'additive',
    cell: (person) => (
      <>
        +{formatInteger(person.linesAdded)}{' '}
        <span className="text-fg-muted">−{formatInteger(person.linesDeleted)}</span>
      </>
    ),
  },
  lines_removed: {
    sort: 'lines_removed',
    label: 'Lines removed',
    metricId: 'lines_deleted_effective',
    range: 'additive',
    cell: (person) => formatInteger(person.linesDeleted),
  },
  share: {
    sort: 'share',
    label: 'Share of current code',
    metricId: 'surviving_share',
    range: 'snapshot',
    cell: (person) => formatShare(person.survivingShare),
  },
  survival_rate: {
    sort: 'survival_rate',
    label: 'Survival rate',
    metricId: 'survival_rate',
    range: 'additive',
    cell: (person) => (person.survivalRate === null ? dash : formatShare(person.survivalRate)),
  },
  active_weeks: {
    sort: 'active_weeks',
    label: 'Active weeks',
    metricId: 'active_weeks',
    range: 'additive',
    cell: (person) => formatInteger(person.activeWeeks),
  },
  last_active: {
    sort: 'last_active',
    label: 'Last active',
    metricId: 'last_contribution_at',
    range: 'all_time',
    cell: (person) => formatDate(person.lastActiveAt),
  },
  issues_closed: {
    sort: 'issues_closed',
    label: 'Issues closed',
    metricId: 'issues_closed',
    range: 'additive',
    cell: (person) => formatInteger(person.issuesClosed),
  },
  median_hours_to_merge: {
    sort: 'median_hours_to_merge',
    label: 'Median time to merge',
    metricId: 'pr_median_hours_to_merge',
    range: 'all_time',
    cell: (person) =>
      person.medianHoursToMerge === null ? dash : `${Math.round(person.medianHoursToMerge)} h`,
  },
  approvals: {
    sort: 'approvals',
    label: 'Approval-only reviews',
    metricId: 'reviews_approval_only',
    range: 'additive',
    cell: (person) => formatInteger(person.reviewsApprovalOnly),
  },
  authors_reviewed: {
    sort: 'authors_reviewed',
    label: 'Authors reviewed',
    metricId: 'authors_reviewed',
    range: 'additive',
    cell: (person) => formatInteger(person.authorsReviewed),
  },
  first_responses: {
    sort: 'first_responses',
    label: 'First responses',
    metricId: 'first_responses',
    range: 'additive',
    cell: (person) => formatInteger(person.firstResponses),
  },
  tenure_days: {
    sort: 'tenure_days',
    label: 'Tenure',
    metricId: 'tenure_days',
    range: 'all_time',
    cell: (person) => `${formatInteger(person.tenureDays)} d`,
  },
};

/** The dashboard table (UI 4.3): delivery first, lines as context. */
export const DASHBOARD_COLUMNS = [
  'prs_merged',
  'reviews_substantive',
  'commits',
  'lines',
  'share',
  'active_weeks',
  'last_active',
] as const;

/** The full people table's grouped headers (UI 4.4). */
export const PEOPLE_GROUPS: readonly {
  label: string;
  columns: readonly Exclude<PeopleSort, 'name'>[];
}[] = [
  { label: 'Code', columns: ['commits', 'lines', 'lines_removed', 'survival_rate', 'share'] },
  { label: 'Delivery', columns: ['prs_merged', 'issues_closed', 'median_hours_to_merge'] },
  {
    label: 'Collaboration',
    columns: ['reviews_substantive', 'approvals', 'authors_reviewed', 'first_responses'],
  },
  { label: 'Sustainability', columns: ['active_weeks', 'tenure_days', 'last_active'] },
];
