import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import {
  DEMO_CURRENT_RUN_ID,
  resetDb,
  seedDemo,
  setupTestDb,
  updateRun,
} from '@shiplog/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { RunStatusResponseSchema } from '../../../../lib/run-status-schema';

let db: Db;
let GET: typeof import('./route').GET;

beforeAll(async () => {
  db = await setupTestDb();
  // The route reads its own config; point it at the test database.
  vi.stubEnv('DATABASE_URL', process.env.TEST_DATABASE_URL ?? '');
  vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
  ({ GET } = await import('./route'));
});
beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await closeDb(db);
  const { getDb } = await import('../../../../lib/data');
  await closeDb(getDb());
  vi.unstubAllEnvs();
});

function call(id: string) {
  return GET(new Request(`http://localhost/api/runs/${id}`), { params: Promise.resolve({ id }) });
}

async function queueRun() {
  const { runId } = await requestAnalysis(db, {
    owner: 'acme',
    name: 'widget',
    now: new Date(),
    cooldownMinutes: 60,
    maxActiveRuns: 20,
  });
  return runId;
}

describe('GET /api/runs/:id', () => {
  test('a queued run reports pending stages', async () => {
    const response = await call(await queueRun());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = RunStatusResponseSchema.parse(await response.json());
    expect(body.status).toBe('queued');
    expect(body.stages.every((stage) => stage.status === 'pending')).toBe(true);
    expect(body.redirectTo).toBeNull();
  });

  test('a stage change written to the database shows up on the next request', async () => {
    const runId = await queueRun();
    await updateRun(db, runId, {
      status: 'running',
      stage: 'scanning_history',
      stages: {
        cloning: {
          status: 'done',
          startedAt: '2026-03-02T10:00:00Z',
          finishedAt: '2026-03-02T10:00:30Z',
          attempts: 1,
        },
        scanning_history: {
          status: 'running',
          startedAt: '2026-03-02T10:00:30Z',
          finishedAt: null,
          attempts: 1,
        },
      },
      progress: { done: 250, total: 1000, label: 'commits' },
      waitingUntil: new Date('2026-03-02T14:05:00Z'),
    });
    const body = RunStatusResponseSchema.parse(await (await call(runId)).json());
    expect(body).toMatchObject({
      status: 'running',
      stage: 'scanning_history',
      progress: { done: 250, total: 1000, label: 'commits' },
      waitingUntil: '2026-03-02T14:05:00.000Z',
    });
    expect(body.stages.slice(0, 2).map((s) => s.status)).toEqual(['done', 'running']);
  });

  test('a ready run says where the dashboard is', async () => {
    await seedDemo(db);
    const body = RunStatusResponseSchema.parse(await (await call(DEMO_CURRENT_RUN_ID)).json());
    expect(body).toMatchObject({
      status: 'ready',
      redirectTo: '/r/demo/shiplog-demo',
      error: null,
    });
  });

  test('a failed run carries safe copy and no internal detail', async () => {
    const runId = await queueRun();
    await updateRun(db, runId, {
      status: 'failed',
      errorCode: 'REPO_TOO_LARGE',
      errorMessage: 'size 9999999 kb > cap at /srv/data/clone-7 stack: Error at foo',
    });
    const response = await call(runId);
    const text = await response.text();
    expect(JSON.parse(text).error).toEqual({
      code: 'REPO_TOO_LARGE',
      message: 'This repository is larger than the size limit for analysis.',
    });
    expect(text).not.toContain('/srv/data');
    expect(text).not.toContain('stack');
  });

  test('unknown and malformed ids answer 404 JSON', async () => {
    for (const id of ['01900000-0000-7000-8000-0000000000ff', 'not-a-uuid', '1; drop table runs']) {
      const response = await call(id);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual({
        error: { code: 'NOT_FOUND', message: 'Run not found.' },
      });
    }
  });
});

describe('failures', () => {
  test('an unexpected error answers a generic 500 without a stack trace', async () => {
    vi.resetModules();
    vi.doMock('../../../../lib/data', () => ({
      getRunStatus: () =>
        Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432 secret-host')),
    }));
    vi.doMock('../../../../lib/logger', () => ({ getLogger: () => ({ error: vi.fn() }) }));
    const { GET: failing } = await import('./route');
    const id = '01900000-0000-7000-8000-000000000001';
    const response = await failing(new Request(`http://localhost/api/runs/${id}`), {
      params: Promise.resolve({ id }),
    });
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({
      error: {
        code: 'INTERNAL',
        message: 'Something went wrong on our side. Please try again later.',
      },
    });
    expect(text).not.toContain('secret-host');
    expect(text).not.toContain('at ');
    vi.doUnmock('../../../../lib/data');
    vi.doUnmock('../../../../lib/logger');
  });
});
