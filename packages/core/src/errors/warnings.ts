/** Degradations that do not fail a run (CONVENTIONS 4.3). Stored in `runs.warnings`. */
export const RUN_WARNING_CODES = [
  'history_truncated',
  'history_rewritten',
  'prs_truncated',
  'issues_unavailable',
  'ownership_sampled',
  'ownership_budget_exceeded',
  'blame_files_timed_out',
  'area_weekly_depth_limited',
  'identities_partially_resolved',
  'summaries_disabled',
  'summaries_capped',
  'summaries_partial',
  'llm_auth_failed',
  'llm_model_unavailable',
  'summaries_rate_limited',
  'narratives_capped',
] as const;

export type RunWarningCode = (typeof RUN_WARNING_CODES)[number];

/**
 * Warnings that only record a deployment choice, not a degradation: a run that has nothing else
 * still ends `ready`, and the UI does not list them.
 */
const INFORMATIONAL_WARNINGS: ReadonlySet<string> = new Set<RunWarningCode>(['summaries_disabled']);

/** True when the warning states a configuration, not a problem with the run. */
export function isInformationalWarning(code: string): boolean {
  return INFORMATIONAL_WARNINGS.has(code);
}

export interface RunWarning {
  code: RunWarningCode;
  message: string;
  data?: Record<string, unknown>;
}

const WARNING_COPY: Record<RunWarningCode, string> = {
  history_truncated:
    'Only the most recent commits were analyzed because the history is very large.',
  history_rewritten:
    'The repository history was rewritten since the last analysis, so the commits that changed were read again.',
  prs_truncated: 'Only the most recently updated pull requests were analyzed.',
  issues_unavailable: 'Issue data could not be loaded, so issue metrics are missing.',
  ownership_sampled: 'Code ownership is estimated from a sample of files.',
  ownership_budget_exceeded:
    'Ownership analysis ran out of time, so ownership is estimated from the files analyzed so far.',
  blame_files_timed_out:
    'Some files took too long to analyze and were left out of ownership figures.',
  area_weekly_depth_limited: 'Weekly activity by area is only available for top-level directories.',
  identities_partially_resolved: 'Some contributors could not be matched to GitHub accounts.',
  summaries_disabled: 'Generated summaries are not enabled for this deployment.',
  summaries_capped: 'Summaries were generated for only part of the pull requests.',
  summaries_partial: 'Some summaries could not be generated.',
  llm_auth_failed: 'The summary provider rejected its credentials, so summaries were skipped.',
  llm_model_unavailable:
    'A configured summary model is not available at the provider, so the summaries that need it were skipped.',
  summaries_rate_limited:
    'The summary provider kept rate limiting us, so some summaries were skipped.',
  narratives_capped: 'Summaries were written for only part of the people.',
};

/** Safe, user-facing copy for a run warning code. */
export function warningCopy(code: RunWarningCode): string {
  return WARNING_COPY[code];
}
