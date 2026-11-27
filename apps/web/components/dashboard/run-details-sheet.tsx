'use client';

import { Check, CircleAlert, CircleDashed, MinusCircle, TriangleAlert } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '../ui/sheet';

export interface RunDetailStage {
  label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'degraded' | 'failed';
  /** Formatted duration, or null when the stage has none. */
  duration: string | null;
}

export interface RunDetails {
  /** Text of the trigger: `Data as of Mar 2, 2026 · a1b2c3d`. */
  triggerText: string;
  facts: { label: string; value: string }[];
  stages: RunDetailStage[];
  warnings: string[];
}

const STATUS_TEXT: Record<RunDetailStage['status'], string> = {
  pending: 'Pending',
  running: 'Running',
  done: 'Done',
  skipped: 'Skipped',
  degraded: 'Degraded',
  failed: 'Failed',
};

/** Icon and words together: the status is never colour alone (UI 7). */
function StageIcon({ status }: { status: RunDetailStage['status'] }) {
  const className = 'size-4 shrink-0';
  switch (status) {
    case 'done':
      return <Check className={className} aria-hidden="true" />;
    case 'skipped':
      return <MinusCircle className={className} aria-hidden="true" />;
    case 'degraded':
      return <TriangleAlert className={`${className} text-warn`} aria-hidden="true" />;
    case 'failed':
      return <CircleAlert className={`${className} text-critical`} aria-hidden="true" />;
    default:
      return <CircleDashed className={className} aria-hidden="true" />;
  }
}

/**
 * The "Data as of" line as a button that opens the run details drawer (UI 3): stages and their
 * durations, ownership method and coverage, summary provider, and the run's warnings.
 */
export function RunDetailsSheet({ details }: { details: RunDetails }) {
  return (
    <Sheet>
      <SheetTrigger className="inline-flex min-h-[24px] items-center text-left text-fg-muted underline decoration-1 underline-offset-[3px] hover:text-fg">
        {details.triggerText}
      </SheetTrigger>
      <SheetContent className="overflow-y-auto">
        <SheetTitle>Run details</SheetTitle>
        <SheetDescription>How this data was produced.</SheetDescription>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {details.facts.map((fact) => (
            <div key={fact.label} className="contents">
              <dt className="text-fg-muted">{fact.label}</dt>
              <dd className="min-w-0 break-words">{fact.value}</dd>
            </div>
          ))}
        </dl>
        <h3 className="text-sm font-semibold">Stages</h3>
        <ol className="flex flex-col gap-1 text-sm">
          {details.stages.map((stage) => (
            <li key={stage.label} className="flex items-center gap-2">
              <StageIcon status={stage.status} />
              <span>{stage.label}</span>
              <span className="text-fg-muted">
                {STATUS_TEXT[stage.status]}
                {stage.duration ? ` · ${stage.duration}` : ''}
              </span>
            </li>
          ))}
        </ol>
        {details.warnings.length > 0 ? (
          <>
            <h3 className="text-sm font-semibold">Notes</h3>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-fg-muted">
              {details.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
