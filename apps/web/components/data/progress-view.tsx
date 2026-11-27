'use client';

import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Circle,
  CirclePause,
  Clock,
  Loader2,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { formatClock, formatDuration, formatInteger } from '../../lib/format';
import { pollDelay } from '../../lib/poll-delay';
import {
  isTerminal,
  type RunStatusResponse,
  RunStatusResponseSchema,
  STAGES,
  type StageStatus,
} from '../../lib/run-status-schema';
import { Card } from '../ui/card';
import { AnalyzeForm } from './analyze-form';
import { ReplacedNotice } from './replaced-notice';
import { WarningsBanner } from './warnings-banner';

interface ProgressViewProps {
  owner: string;
  name: string;
  initial: RunStatusResponse;
}

/** What a stage row shows: the stored state, or one derived from the run as a whole. */
type RowState = StageStatus | 'paused' | 'not_run';

const ROW_WORD: Record<RowState, string> = {
  pending: 'Waiting',
  running: 'In progress',
  done: 'Done',
  skipped: 'Skipped',
  degraded: 'Done with limits',
  failed: 'Failed',
  paused: 'Paused',
  not_run: 'Not run',
};

const ICON_SIZE = 'size-5 shrink-0 translate-y-[3px]';

function StageIcon({ state }: { state: RowState }) {
  switch (state) {
    case 'done':
      return <CheckCircle2 className={`${ICON_SIZE} text-accent`} aria-hidden="true" />;
    case 'running':
      return <Loader2 className={`${ICON_SIZE} animate-spin text-accent`} aria-hidden="true" />;
    case 'paused':
      return <CirclePause className={`${ICON_SIZE} text-fg-muted`} aria-hidden="true" />;
    case 'degraded':
      return <AlertTriangle className={`${ICON_SIZE} text-warn`} aria-hidden="true" />;
    case 'failed':
      return <XCircle className={`${ICON_SIZE} text-critical`} aria-hidden="true" />;
    case 'skipped':
    case 'not_run':
      return <MinusCircle className={`${ICON_SIZE} text-fg-subtle`} aria-hidden="true" />;
    default:
      return <Circle className={`${ICON_SIZE} text-fg-subtle`} aria-hidden="true" />;
  }
}

function progressText(progress: NonNullable<RunStatusResponse['progress']>): string {
  const counts =
    progress.total === null
      ? formatInteger(progress.done)
      : `${formatInteger(progress.done)} / ${formatInteger(progress.total)}`;
  return `${counts} ${progress.label}`;
}

function rowState(status: RunStatusResponse, stage: RunStatusResponse['stages'][number]): RowState {
  if (stage.status === 'running' && status.waitingUntil !== null && !isTerminal(status.status)) {
    return 'paused';
  }
  if (stage.status === 'pending' && status.status === 'failed') return 'not_run';
  return stage.status;
}

function headline(status: RunStatusResponse, isPaused: boolean): string {
  if (isPaused) return 'Paused';
  switch (status.status) {
    case 'queued':
      return 'Waiting to start';
    case 'running':
      return 'Analysis in progress';
    case 'failed':
      return 'Analysis failed';
    default:
      return 'Analysis complete';
  }
}

/**
 * Who rate limited the run: only the summarizing stage talks to the summary provider; every other
 * stage that waits is waiting on GitHub.
 */
function pauseCause(stage: RunStatusResponse['stage']): { sentence: string; paragraph: string } {
  return stage === 'summarizing'
    ? {
        sentence: 'the summary provider is rate limited',
        paragraph: 'the summary provider is rate limiting us',
      }
    : { sentence: 'of a GitHub rate limit', paragraph: 'of the GitHub rate limit' };
}

/**
 * What a screen reader hears when the stage changes (polite live region). A failure is announced
 * by the alert panel instead, so it is deliberately empty here: one announcement, not two.
 */
function announcement(status: RunStatusResponse, isPaused: boolean): string {
  if (status.status === 'failed') return '';
  if (status.status === 'superseded') return 'This analysis was replaced.';
  if (status.status === 'queued') return 'Waiting to start.';
  if (isTerminal(status.status)) return 'Analysis complete. Opening the dashboard.';
  if (isPaused) return `Paused because ${pauseCause(status.stage).sentence}.`;
  const current = STAGES.find((stage) => stage.id === status.stage);
  return current ? `Now: ${current.label}.` : 'Analysis in progress.';
}

/** `HH:MM` in the viewer's time zone. Only called after mount, so server and client agree. */
function formatLocalClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * Progress page body (UI 4.2). Polls `/api/runs/:id` (every 2 s, 5 s after the first minute, 30 s
 * while paused on a rate limit), shows the seven stages with their state, and moves on when the
 * run finishes: `ready` and `partial` go to the dashboard, `superseded` follows the run that
 * replaced it, `failed` shows a safe message and a retry button.
 */
export function ProgressView({ owner, name, initial }: ProgressViewProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [hasConnectionProblem, setHasConnectionProblem] = useState(false);
  const [isMissing, setIsMissing] = useState(false);
  const [localResume, setLocalResume] = useState<string | null>(null);
  // Read by the poll loop right after each response, before React has re-rendered.
  const waitingUntilRef = useRef(initial.waitingUntil);

  const runId = status.id;
  const terminal = isTerminal(status.status);

  useEffect(() => {
    if (terminal || isMissing) return;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;

    const schedule = () => {
      const until = waitingUntilRef.current ? Date.parse(waitingUntilRef.current) : null;
      const now = Date.now();
      timer = setTimeout(poll, pollDelay(now - startedAt, until, now));
    };

    const poll = async () => {
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
          cache: 'no-store',
        });
        if (response.status === 404) {
          setIsMissing(true);
          return;
        }
        const parsed = RunStatusResponseSchema.safeParse(await response.json());
        if (!response.ok || !parsed.success) throw new Error('unexpected status response');
        waitingUntilRef.current = parsed.data.waitingUntil;
        setStatus(parsed.data);
        setHasConnectionProblem(false);
      } catch {
        // Transient: keep the last known state and try again on the next tick.
        setHasConnectionProblem(true);
      }
      if (!cancelled) schedule();
    };

    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runId, terminal, isMissing]);

  const redirectTo = status.redirectTo;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  // The worker sets `waitingUntil` while it sleeps on a rate limit and clears it on resume.
  const waitingUntil = !terminal ? status.waitingUntil : null;
  const isPaused = waitingUntil !== null;

  useEffect(() => {
    setLocalResume(waitingUntil ? formatLocalClock(waitingUntil) : null);
  }, [waitingUntil]);

  if (status.status === 'superseded') {
    return <ReplacedNotice owner={owner} name={name} isFollowing={status.redirectTo !== null} />;
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          <span className="font-mono text-[0.9em]">
            {owner}/{name}
          </span>
        </h1>
        <p className="flex items-center gap-2 text-fg-muted">
          {isPaused ? <Clock className="size-4" aria-hidden="true" /> : null}
          {headline(status, isPaused)}
        </p>
      </div>

      <p className="sr-only" aria-live="polite">
        {announcement(status, isPaused)}
      </p>

      {status.status === 'failed' && status.error ? (
        <Card className="flex flex-col items-start gap-3 border-critical p-4" role="alert">
          <p className="flex items-start gap-2 font-medium">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden="true" />
            <span>{status.error.message}</span>
          </p>
          <AnalyzeForm repo={`${owner}/${name}`} submitLabel="Try again" />
        </Card>
      ) : null}

      {isMissing ? (
        <p role="alert" className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden="true" />
          This analysis could not be found. It may have been removed.
        </p>
      ) : null}

      {waitingUntil ? (
        <p className="text-fg-muted">
          Paused until {localResume ?? `${formatClock(waitingUntil)} UTC`}
          {localResume ? ` (${formatClock(waitingUntil)} UTC)` : ''} because{' '}
          {pauseCause(status.stage).paragraph}. It continues by itself.
        </p>
      ) : null}

      {hasConnectionProblem && !terminal ? (
        <p className="text-fg-muted">Connection problem. Retrying&hellip;</p>
      ) : null}

      <ol className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {status.stages.map((stage, index) => {
          const label = STAGES[index]?.label ?? stage.id;
          const state = rowState(status, stage);
          const isCurrent = stage.status === 'running';
          return (
            <li
              key={stage.id}
              className="flex items-baseline gap-3 px-4 py-3"
              aria-current={isCurrent ? 'step' : undefined}
            >
              <StageIcon state={state} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={
                    state === 'pending' || state === 'not_run' ? 'text-fg-muted' : 'font-medium'
                  }
                >
                  {label}
                </span>
                {isCurrent && status.progress ? (
                  <span className="text-sm text-fg-muted tabular">
                    {progressText(status.progress)}
                  </span>
                ) : null}
              </div>
              <span className="shrink-0 text-sm text-fg-muted tabular">
                {ROW_WORD[state]}
                {stage.durationMs !== null ? ` · ${formatDuration(stage.durationMs)}` : ''}
              </span>
            </li>
          );
        })}
      </ol>

      <WarningsBanner warnings={status.warnings} />
    </>
  );
}
