import type { Db } from '../client';
import type { RunStageName } from '../schema';
import { runEvents } from '../schema';

export interface RunEventInput {
  runId: string;
  level: 'info' | 'warn' | 'error';
  stage: RunStageName | null;
  /** Machine-readable, e.g. `stage_started` or an error code. */
  code: string;
  /** Safe, user-displayable text: never secrets, emails or raw upstream errors. */
  message: string;
  data?: Record<string, unknown>;
  at: Date;
}

/** Appends one row to the run's event log (shown on the progress page). */
export async function writeRunEvent(db: Db, event: RunEventInput): Promise<void> {
  await db.insert(runEvents).values({
    runId: event.runId,
    level: event.level,
    stage: event.stage,
    code: event.code,
    message: event.message,
    data: event.data ?? null,
    at: event.at,
  });
}
