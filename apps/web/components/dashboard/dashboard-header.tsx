import type { RepoRef, RunInfo } from '@shiplog/db/read';
import { ExternalLink } from 'lucide-react';
import type { RefreshState } from '../../lib/dashboard-view';
import { formatClock } from '../../lib/format';
import type { KeptParams } from '../../lib/range-href';
import { githubRepoUrl } from '../../lib/urls';
import { AnalyzeForm } from '../data/analyze-form';
import { RangePicker } from '../data/range-picker';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { buildRunDetails } from './run-details';
import { RunDetailsSheet } from './run-details-sheet';

function RefreshControl({ repo, state }: { repo: string; state: RefreshState }) {
  if (state.kind === 'available') return <AnalyzeForm repo={repo} submitLabel="Refresh" />;
  const reason =
    state.kind === 'active'
      ? 'A refresh is already running.'
      : `Refreshed recently. Available again at ${formatClock(state.until)} UTC.`;
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button disabled title={reason} aria-describedby="refresh-reason">
        Refresh
      </Button>
      <p id="refresh-reason" className="text-xs text-fg-muted">
        {reason}
      </p>
    </div>
  );
}

interface DashboardHeaderProps {
  repo: RepoRef;
  run: RunInfo;
  /** The page path (`/r/owner/name`), for the range picker's links. */
  path: string;
  range: string;
  kept: KeptParams;
  refresh: RefreshState;
}

/**
 * Dashboard header (UI 4.3 item 1): repository (external link), description, the "Data as of" line
 * that opens the run details, the Refresh button and the range picker.
 */
export function DashboardHeader({ repo, run, path, range, kept, refresh }: DashboardHeaderProps) {
  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            <a
              href={githubRepoUrl(repo.owner, repo.name)}
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 font-mono text-[0.9em] break-all"
            >
              {repo.owner}/{repo.name}
              <ExternalLink className="size-4 shrink-0" aria-hidden="true" />
              <span className="sr-only"> on GitHub</span>
            </a>
          </h1>
          {repo.description ? <p className="max-w-3xl text-fg-muted">{repo.description}</p> : null}
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <RunDetailsSheet details={buildRunDetails(run)} />
            {repo.isArchived ? <Badge>Archived</Badge> : null}
            {repo.isFork ? <Badge>Fork</Badge> : null}
          </p>
        </div>
        <RefreshControl repo={`${repo.owner}/${repo.name}`} state={refresh} />
      </div>
      <RangePicker path={path} range={range} kept={kept} />
    </header>
  );
}
