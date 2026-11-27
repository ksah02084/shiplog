import 'server-only';
import { ERROR_DEFAULTS, type ErrorCode, userMessage } from '@shiplog/core';
import type { RunStatus } from '@shiplog/db/read';
import { type RunStatusResponse, RunStatusResponseSchema, STAGES } from './run-status-schema';
import { analyzingPath, repoPath } from './urls';
import { displayWarnings } from './warnings';

function isErrorCode(code: string | null): code is ErrorCode {
  return code !== null && Object.hasOwn(ERROR_DEFAULTS, code);
}

function stageEntries(status: RunStatus): RunStatusResponse['stages'] {
  return STAGES.map(({ id }) => {
    const state = status.stages[id];
    const startedAt = state?.startedAt ? Date.parse(state.startedAt) : Number.NaN;
    const finishedAt = state?.finishedAt ? Date.parse(state.finishedAt) : Number.NaN;
    const hasDuration = Number.isFinite(startedAt) && Number.isFinite(finishedAt);
    return {
      id,
      status: state?.status ?? 'pending',
      durationMs: hasDuration ? Math.max(0, finishedAt - startedAt) : null,
    };
  });
}

/** Where a finished run sends the viewer: the dashboard, or the run that replaced this one. */
function redirectFor(status: RunStatus): string | null {
  const owner = status.repo?.owner ?? status.requestedOwner;
  const name = status.repo?.name ?? status.requestedName;
  if (status.status === 'ready' || status.status === 'partial') return repoPath(owner, name);
  if (status.status === 'superseded' && status.duplicateOfRunId) {
    return analyzingPath(owner, name, status.duplicateOfRunId);
  }
  return null;
}

/**
 * Maps a run to the status JSON. Copy comes from core (`userMessage`, `warningCopy`); the stored
 * `error_message` and warning messages are developer-facing and never forwarded (ARCHITECTURE 9).
 * The result is parsed against the schema, so a drifting shape fails loudly on the server.
 */
export function toRunStatusResponse(status: RunStatus): RunStatusResponse {
  const code: ErrorCode = isErrorCode(status.errorCode) ? status.errorCode : 'INTERNAL';
  return RunStatusResponseSchema.parse({
    id: status.id,
    status: status.status,
    stage: status.stage,
    stages: stageEntries(status),
    progress: status.progress,
    waitingUntil: status.waitingUntil ? status.waitingUntil.toISOString() : null,
    warnings: displayWarnings(status.warnings),
    error: status.status === 'failed' ? { code, message: userMessage(code) } : null,
    redirectTo: redirectFor(status),
  });
}
