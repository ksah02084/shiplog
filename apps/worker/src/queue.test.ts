import { describe, expect, test } from 'vitest';
import { JobPayloadSchema, jobIdFor, retryDelayMs, STAGE_NAMES } from './queue';

const RUN_ID = '01a1e22b-e064-75db-bf87-f60729211985';

describe('job payload', () => {
  test('accepts a run id and a known stage', () => {
    expect(JobPayloadSchema.parse({ runId: RUN_ID, stage: 'cloning' })).toEqual({
      runId: RUN_ID,
      stage: 'cloning',
    });
  });

  test.each([
    { runId: 'nope', stage: 'cloning' },
    { runId: RUN_ID, stage: 'deploying' },
    { runId: RUN_ID },
    { stage: 'cloning' },
  ])('rejects %j', (payload) => {
    expect(JobPayloadSchema.safeParse(payload).success).toBe(false);
  });

  test('stage names follow the run_stage enum order', () => {
    expect(STAGE_NAMES).toEqual([
      'cloning',
      'scanning_history',
      'resolving_identities',
      'fetching_github',
      'aggregating',
      'analyzing_ownership',
      'summarizing',
    ]);
  });
});

test('job ids are unique per run and stage and contain no colon', () => {
  const id = jobIdFor({ runId: RUN_ID, stage: 'fetching_github' });
  expect(id).toBe(`${RUN_ID}__fetching_github`);
  expect(id).not.toContain(':');
});

describe('retryDelayMs', () => {
  const backoff = { defaultMs: 10_000, unavailableMs: 60_000 };
  const err = (code: string) => Object.assign(new Error('x'), { code });

  test('doubles from the default base', () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(n, err('GIT_TIMEOUT'), backoff))).toEqual([
      10_000, 20_000, 40_000, 80_000,
    ]);
  });

  test('GITHUB_UNAVAILABLE starts from the longer base', () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(n, err('GITHUB_UNAVAILABLE'), backoff))).toEqual([
      60_000, 120_000, 240_000, 480_000,
    ]);
  });

  test('an unknown error uses the default base', () => {
    expect(retryDelayMs(1, undefined, backoff)).toBe(10_000);
  });
});
