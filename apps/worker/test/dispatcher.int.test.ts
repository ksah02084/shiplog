import { closeDb, type Db } from '@shiplog/db';
import { requestAnalysis } from '@shiplog/db/commands';
import * as schema from '@shiplog/db/schema';
import { resetDb, setupTestDb } from '@shiplog/db/testing';
import { getRunRecord } from '@shiplog/db/worker';
import { markStageStarted } from '@shiplog/db/write';
import { createSilentLogger } from '@shiplog/github/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createDispatcher, MAX_STAGE_ATTEMPTS } from '../src/dispatcher';
import type { JobPayload, PipelineQueue } from '../src/queue';

let db: Db;

beforeAll(async () => {
  db = await setupTestDb();
});
beforeEach(() => resetDb(db));
afterAll(() => closeDb(db));

const MINUTE = 60_000;

/** An in-memory queue: jobs stay "live" until a test removes them. */
function fakeQueue(opts: { failEnqueue?: boolean } = {}) {
  const live = new Set<string>();
  const enqueued: JobPayload[] = [];
  const key = (p: JobPayload) => `${p.runId}/${p.stage}`;
  const queue = {
    enqueue: async (payload: JobPayload) => {
      if (opts.failEnqueue) throw new Error('redis is down');
      enqueued.push(payload);
      live.add(key(payload));
    },
    isLive: async (payload: JobPayload) => live.has(key(payload)),
    bull: undefined,
    close: async () => undefined,
  } as unknown as PipelineQueue;
  return { queue, enqueued, live, key };
}

function dispatcherFor(queue: PipelineQueue, now: () => Date) {
  return createDispatcher({ db, clock: { now }, logger: createSilentLogger() }, queue, {
    staleMs: 10 * MINUTE,
  });
}

async function request(name: string, now: Date): Promise<string> {
  const { runId } = await requestAnalysis(db, {
    owner: 'acme',
    name,
    now,
    cooldownMinutes: 0,
    maxActiveRuns: 20,
  });
  return runId;
}

describe('dispatcher', () => {
  test('claims queued runs and enqueues their first stage once', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const { queue, enqueued } = fakeQueue();
    const a = await request('a', t0);
    const b = await request('b', new Date(t0.getTime() + 1000));
    const dispatcher = dispatcherFor(queue, () => t0);

    await dispatcher.tick();
    await dispatcher.tick();
    expect(enqueued).toEqual([
      { runId: a, stage: 'cloning' },
      { runId: b, stage: 'cloning' },
    ]);
    expect(await getRunRecord(db, a)).toMatchObject({ status: 'running', stage: 'cloning' });
  });

  test('re-enqueues a running run with a stale heartbeat and no live job', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const fake = fakeQueue();
    const runId = await request('a', t0);
    await dispatcherFor(fake.queue, () => t0).tick();
    fake.live.clear();
    fake.enqueued.length = 0;

    // Fresh heartbeat: left alone.
    await dispatcherFor(fake.queue, () => new Date(t0.getTime() + 5 * MINUTE)).tick();
    expect(fake.enqueued).toEqual([]);

    const later = new Date(t0.getTime() + 11 * MINUTE);
    await dispatcherFor(fake.queue, () => later).tick();
    expect(fake.enqueued).toEqual([{ runId, stage: 'cloning' }]);
    expect((await getRunRecord(db, runId))?.heartbeatAt).toEqual(later);

    // The heartbeat was refreshed and the job is live again: nothing more to do.
    await dispatcherFor(fake.queue, () => new Date(later.getTime() + MINUTE)).tick();
    expect(fake.enqueued).toHaveLength(1);
  });

  test('a stale run whose job is still live (a delayed rate-limit wait) is left alone', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const fake = fakeQueue();
    await request('a', t0);
    await dispatcherFor(fake.queue, () => t0).tick();
    fake.enqueued.length = 0;
    await dispatcherFor(fake.queue, () => new Date(t0.getTime() + 60 * MINUTE)).tick();
    expect(fake.enqueued).toEqual([]);
  });

  test('a failed enqueue leaves the claimed run recoverable instead of throwing', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const down = fakeQueue({ failEnqueue: true });
    const runId = await request('a', t0);
    await dispatcherFor(down.queue, () => t0).tick();
    expect(await getRunRecord(db, runId)).toMatchObject({ status: 'running' });

    const up = fakeQueue();
    await dispatcherFor(up.queue, () => new Date(t0.getTime() + 11 * MINUTE)).tick();
    expect(up.enqueued).toEqual([{ runId, stage: 'cloning' }]);
  });

  test('a stalled stage that already started MAX_STAGE_ATTEMPTS times is failed, not re-enqueued', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const fake = fakeQueue();
    const runId = await request('a', t0);
    await dispatcherFor(fake.queue, () => t0).tick();
    fake.live.clear();
    fake.enqueued.length = 0;
    for (let i = 0; i < MAX_STAGE_ATTEMPTS; i++) {
      await markStageStarted(db, { runId, stage: 'cloning', now: t0 });
    }

    const later = new Date(t0.getTime() + 11 * MINUTE);
    await dispatcherFor(fake.queue, () => later).tick();
    expect(fake.enqueued).toEqual([]);
    const run = await getRunRecord(db, runId);
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'INTERNAL',
      errorMessage: 'Something went wrong on our side. Please try again later.',
    });
    expect(run?.stages.cloning?.status).toBe('failed');
    const events = await db.select().from(schema.runEvents);
    expect(events.map((e) => e.code)).toEqual(['INTERNAL']);
  });

  test('just below the cap a stalled run is still recovered', async () => {
    const t0 = new Date('2026-03-01T00:00:00Z');
    const fake = fakeQueue();
    const runId = await request('a', t0);
    await dispatcherFor(fake.queue, () => t0).tick();
    fake.live.clear();
    fake.enqueued.length = 0;
    for (let i = 0; i < MAX_STAGE_ATTEMPTS - 1; i++) {
      await markStageStarted(db, { runId, stage: 'cloning', now: t0 });
    }
    await dispatcherFor(fake.queue, () => new Date(t0.getTime() + 11 * MINUTE)).tick();
    expect(fake.enqueued).toEqual([{ runId, stage: 'cloning' }]);
  });

  test('start and stop run the loop and end it cleanly', async () => {
    const { queue, enqueued } = fakeQueue();
    const runId = await request('a', new Date());
    const dispatcher = createDispatcher(
      { db, clock: { now: () => new Date() }, logger: createSilentLogger() },
      queue,
      { intervalMs: 20 },
    );
    dispatcher.start();
    dispatcher.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await dispatcher.stop();
    expect(enqueued).toEqual([{ runId, stage: 'cloning' }]);
  });
});
