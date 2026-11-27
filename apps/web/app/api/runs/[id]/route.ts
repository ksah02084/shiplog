import { toAppError, userMessage } from '@shiplog/core';
import { getRunStatus } from '../../../../lib/data';
import { getLogger } from '../../../../lib/logger';
import { toRunStatusResponse } from '../../../../lib/run-status';
import { parseRunId } from '../../../../lib/view-params';

const NO_STORE = { 'Cache-Control': 'no-store' };

function errorResponse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: NO_STORE });
}

/**
 * Status of one run for the progress page poller (UI 4.2). Unknown or malformed ids answer 404;
 * unexpected failures answer a generic 500. Responses never carry stack traces or raw errors
 * (ARCHITECTURE 9).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const runId = parseRunId(id);
  if (runId === null) return errorResponse(404, 'NOT_FOUND', 'Run not found.');
  try {
    const status = await getRunStatus(runId);
    if (!status) return errorResponse(404, 'NOT_FOUND', 'Run not found.');
    return Response.json(toRunStatusResponse(status), { headers: NO_STORE });
  } catch (error) {
    const appError = toAppError(error);
    getLogger().error({ err: appError, code: appError.code, runId }, 'run status failed');
    return errorResponse(500, 'INTERNAL', userMessage('INTERNAL'));
  }
}
