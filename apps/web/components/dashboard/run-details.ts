import type { RunInfo } from '@shiplog/db/read';
import { formatDate, formatDuration, formatPercent, shortSha } from '../../lib/format';
import { displayWarnings } from '../../lib/warnings';
import type { RunDetails } from './run-details-sheet';

const STAGE_LABELS: Record<RunInfo['stages'][number]['id'], string> = {
  cloning: 'Cloning',
  scanning_history: 'Scanning history',
  resolving_identities: 'Resolving identities',
  fetching_github: 'Fetching GitHub data',
  aggregating: 'Aggregating',
  analyzing_ownership: 'Analyzing ownership',
  summarizing: 'Summarizing',
};

/** What the drawer says about code ownership: the method and how much of the code it covers. */
export function ownershipText(run: Pick<RunInfo, 'ownershipMethod' | 'ownershipCoverage'>): string {
  const coverage =
    run.ownershipCoverage === null ? '' : ` (${formatPercent(run.ownershipCoverage)} of lines)`;
  if (run.ownershipMethod === 'sampled') return `Estimated from a sample${coverage}`;
  if (run.ownershipMethod === 'full') return `Full blame${coverage}`;
  return 'Not available';
}

/** Plain strings for the run details drawer, formatted on the server. */
export function buildRunDetails(run: RunInfo): RunDetails {
  const sha = run.headSha ? ` · ${shortSha(run.headSha)}` : '';
  return {
    triggerText: `Data as of ${formatDate(run.finishedAt)}${sha}`,
    facts: [
      { label: 'Finished', value: `${formatDate(run.finishedAt)} (UTC)` },
      ...(run.headSha ? [{ label: 'Commit', value: run.headSha }] : []),
      { label: 'Run', value: run.kind === 'full' ? 'Full analysis' : 'Incremental refresh' },
      { label: 'Ownership', value: ownershipText(run) },
      {
        label: 'Summaries',
        value: run.llm
          ? [run.llm.provider, run.llm.fastModel, run.llm.smartModel].filter(Boolean).join(' · ')
          : 'Summaries disabled',
      },
    ],
    stages: run.stages.map((stage) => ({
      label: STAGE_LABELS[stage.id],
      status: stage.status,
      duration: stage.durationMs === null ? null : formatDuration(stage.durationMs),
    })),
    warnings: displayWarnings(run.warnings).map((warning) => warning.message),
  };
}
