import type { RunInfo } from '@shiplog/db/read';
import { CircleAlert, Info, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { formatPercent } from '../../lib/format';
import { SampledBadge } from '../ui/badge';

/** Where ownership figures are shown: says when they are an estimate or cover only part of the code. */
export function OwnershipNotice({
  run,
}: {
  run: Pick<RunInfo, 'ownershipMethod' | 'ownershipCoverage'>;
}) {
  const coverage = run.ownershipCoverage;
  if (run.ownershipMethod === 'sampled') {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <SampledBadge coverage={coverage ?? 0} />
        Owners, shares and bus factors are extrapolated from the files that were analyzed.
      </p>
    );
  }
  if (coverage !== null && coverage < 0.999) {
    return (
      <p className="flex items-center gap-2 text-xs text-fg-muted">
        <Info className="size-3.5 shrink-0" aria-hidden="true" />
        Ownership covers {formatPercent(coverage)} of lines; files that took too long are left out.
      </p>
    );
  }
  return null;
}

/** A refresh that failed while an earlier run is still live (UI 3): the data below is that run. */
export function RefreshFailedNotice({ message }: { message: string }) {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-critical bg-surface px-4 py-3 text-sm"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden="true" />
      <span>
        <strong className="font-semibold">Latest refresh failed:</strong> {message} The figures
        below are from the previous successful analysis.
      </span>
    </p>
  );
}

/** A refresh is running while the previous analysis stays live. */
export function RefreshActiveNotice({ progressHref }: { progressHref: string }) {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
    >
      <RefreshCw className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        A refresh is in progress. These figures are from the previous analysis.{' '}
        <Link href={progressHref}>View progress</Link>
      </span>
    </p>
  );
}
