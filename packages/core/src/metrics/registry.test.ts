import { describe, expect, test } from 'vitest';
import { METRIC_IDS, METRIC_REGISTRY } from './registry';

/** Ids from METRICS §11 ("first / last contribution" is one row with two ids). */
const SPEC_IDS = [
  'commits',
  'lines_added_effective',
  'lines_deleted_effective',
  'lines_excluded',
  'surviving_lines',
  'survival_rate',
  'churn_rate',
  'files_touched',
  'modules_touched',
  'prs_opened',
  'prs_merged',
  'prs_by_kind',
  'pr_median_hours_to_merge',
  'issues_closed',
  'issues_closed_weighted',
  'reviews_substantive',
  'reviews_approval_only',
  'authors_reviewed',
  'review_partners',
  'first_responses',
  'first_contribution_at',
  'last_contribution_at',
  'tenure_days',
  'active_weeks',
  'active_week_ratio',
  'surviving_share',
  'area_share',
  'area_last_change',
  'modules_top_owner',
  'bus_factor',
  'modules_sole_knowledge',
  'modules_at_risk',
  'top_owner_share',
  'ownership_lines',
  'ownership_coverage',
  'top_owner_last_active',
  'feature_clusters',
  'contributors',
  'commits_reverted',
  'area_files',
  'area_prs',
  'pr_time_to_merge',
  'pr_lines_effective',
];

describe('metric registry', () => {
  test('contains exactly the METRICS §11 ids', () => {
    expect([...METRIC_IDS].sort()).toEqual([...SPEC_IDS].sort());
    expect(Object.keys(METRIC_REGISTRY).sort()).toEqual([...SPEC_IDS].sort());
  });

  test.each(SPEC_IDS)('%s is well formed', (id) => {
    const entry = METRIC_REGISTRY[id as keyof typeof METRIC_REGISTRY];
    expect(entry.id).toBe(id);
    expect(entry.label.length).toBeGreaterThan(0);
    expect(entry.short.length).toBeGreaterThan(10);
    expect(entry.docAnchor).toMatch(/^#[a-z-]+$/);
    expect(['additive', 'snapshot', 'all_time']).toContain(entry.rangeBehavior);
  });

  test.each([
    ['commits', 'additive', '#commits'],
    ['survival_rate', 'additive', '#survival'],
    ['churn_rate', 'all_time', '#churn'],
    ['bus_factor', 'snapshot', '#knowledge'],
    ['commits_reverted', 'all_time', '#durability'],
    ['active_weeks', 'additive', '#active-weeks'],
  ])('%s behavior and anchor', (id, range, anchor) => {
    const entry = METRIC_REGISTRY[id as keyof typeof METRIC_REGISTRY];
    expect(entry.rangeBehavior).toBe(range);
    expect(entry.docAnchor).toBe(anchor);
  });
});
