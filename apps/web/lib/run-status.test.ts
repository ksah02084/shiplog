import type { RunStatus } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { toRunStatusResponse } from './run-status';
import { RunStatusResponseSchema } from './run-status-schema';

const ID = '01900000-0000-7000-8000-000000000001';

function run(overrides: Partial<RunStatus> = {}): RunStatus {
  return {
    id: ID,
    status: 'running',
    stage: 'scanning_history',
    stages: {
      cloning: {
        status: 'done',
        startedAt: '2026-03-02T10:00:00.000Z',
        finishedAt: '2026-03-02T10:00:42.000Z',
        attempts: 1,
      },
      scanning_history: {
        status: 'running',
        startedAt: '2026-03-02T10:00:42.000Z',
        finishedAt: null,
        attempts: 1,
      },
    },
    progress: { done: 120, total: 400, label: 'commits' },
    warnings: [],
    errorCode: null,
    errorMessage: null,
    duplicateOfRunId: null,
    waitingUntil: null,
    requestedOwner: 'Acme',
    requestedName: 'App',
    repo: null,
    createdAt: new Date('2026-03-02T09:59:00Z'),
    startedAt: new Date('2026-03-02T10:00:00Z'),
    finishedAt: null,
    ...overrides,
  };
}

describe('toRunStatusResponse', () => {
  test('lists all seven stages in order, filling in pending ones', () => {
    const response = toRunStatusResponse(run());
    expect(response.stages.map((s) => s.id)).toEqual([
      'cloning',
      'scanning_history',
      'resolving_identities',
      'fetching_github',
      'aggregating',
      'analyzing_ownership',
      'summarizing',
    ]);
    expect(response.stages.map((s) => s.status)).toEqual([
      'done',
      'running',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(response.stages[0]?.durationMs).toBe(42_000);
    expect(response.stages[1]?.durationMs).toBeNull();
    expect(response.progress).toEqual({ done: 120, total: 400, label: 'commits' });
    expect(response.redirectTo).toBeNull();
    expect(response.error).toBeNull();
  });

  test('output always satisfies the response schema', () => {
    const response = toRunStatusResponse(run());
    expect(RunStatusResponseSchema.safeParse(response).success).toBe(true);
  });

  test('ready and partial runs redirect to the dashboard under the canonical name', () => {
    const repo = { owner: 'acme', name: 'app' };
    expect(toRunStatusResponse(run({ status: 'ready', repo })).redirectTo).toBe('/r/acme/app');
    expect(toRunStatusResponse(run({ status: 'partial', repo: null })).redirectTo).toBe(
      '/r/Acme/App',
    );
  });

  test('a superseded run follows the run that replaced it', () => {
    const other = '01900000-0000-7000-8000-000000000002';
    const response = toRunStatusResponse(run({ status: 'superseded', duplicateOfRunId: other }));
    expect(response.redirectTo).toBe(`/r/Acme/App/analyzing?run=${other}`);
  });

  test('failed runs carry user copy, never the stored developer message', () => {
    const response = toRunStatusResponse(
      run({
        status: 'failed',
        errorCode: 'REPO_NOT_FOUND',
        errorMessage: 'GET /repos/acme/app 404 at stack frame secret',
      }),
    );
    expect(response.error).toEqual({
      code: 'REPO_NOT_FOUND',
      message: 'We could not find that repository on GitHub.',
    });
    expect(JSON.stringify(response)).not.toContain('secret');
  });

  test('an unknown or missing error code becomes INTERNAL', () => {
    expect(toRunStatusResponse(run({ status: 'failed', errorCode: 'WEIRD' })).error?.code).toBe(
      'INTERNAL',
    );
    expect(toRunStatusResponse(run({ status: 'failed', errorCode: null })).error?.code).toBe(
      'INTERNAL',
    );
  });

  test('warnings use core copy and unknown codes are dropped', () => {
    const response = toRunStatusResponse(
      run({
        warnings: [
          { code: 'ownership_sampled', message: 'internal wording' },
          { code: 'brand_new_code' as never, message: 'x' },
        ],
      }),
    );
    expect(response.warnings).toEqual([
      { code: 'ownership_sampled', message: 'Code ownership is estimated from a sample of files.' },
    ]);
  });

  test('waiting time is an ISO string', () => {
    const response = toRunStatusResponse(run({ waitingUntil: new Date('2026-03-02T14:05:00Z') }));
    expect(response.waitingUntil).toBe('2026-03-02T14:05:00.000Z');
  });
});
