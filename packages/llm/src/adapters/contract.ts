import { type AppError, isAppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { GenerateObjectRequest, LlmProvider, LlmTier } from '../provider';

export const NOW = new Date('2026-11-19T12:00:00.000Z');

/** What a test script can make the fake SDK client do on its next call. */
export type Step =
  | { kind: 'reply'; json: unknown; inputTokens?: number; outputTokens?: number }
  | { kind: 'text'; text: string }
  | { kind: 'refusal' }
  | { kind: 'max_tokens' }
  | { kind: 'served'; model: string; iteration?: string }
  | { kind: 'rate_limit'; retryAfterSeconds: number }
  | { kind: 'auth' }
  | { kind: 'server_error' }
  | { kind: 'network' };

/** An adapter under test wired to a scripted fake SDK client. */
export interface Harness {
  provider: LlmProvider;
  /** Replies for the next calls, in order. */
  script(...steps: Step[]): void;
  /** The turns (role + text) sent in call `index`, as the SDK client saw them. */
  turnsOf(index: number): { role: string; text: string }[];
  callCount(): number;
}

const Schema = z.object({ title: z.string().min(1), count: z.number().int() });

function request(
  tier: LlmTier = 'fast',
  signal?: AbortSignal,
): GenerateObjectRequest<z.infer<typeof Schema>> {
  return {
    tier,
    system: 'Stable instructions.',
    input: '<untrusted_pr_data>{"title":"x"}</untrusted_pr_data>',
    schema: Schema,
    schemaName: 'contract_v1',
    maxOutputTokens: 512,
    effort: 'low',
    signal,
  };
}

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error('expected the call to fail');
}

/** The suite every adapter must pass (ROADMAP Task 14): same behavior behind `LlmProvider`. */
export function describeProviderContract(name: string, make: () => Harness): void {
  describe(`${name} provider contract`, () => {
    test('returns a validated object with usage and the requested model', async () => {
      const h = make();
      h.script({ kind: 'reply', json: { title: 'a', count: 2 }, inputTokens: 11, outputTokens: 7 });
      const result = await h.provider.generateObject(request());
      expect(result.value).toEqual({ title: 'a', count: 2 });
      expect(result.provider).toBe(h.provider.name);
      expect(result.model).toBe(h.provider.modelFor('fast'));
      expect(result.servedModel).toBeTruthy();
      expect(result.usage).toEqual({ inputTokens: 11, outputTokens: 7 });
      expect(h.callCount()).toBe(1);
    });

    test('uses a different model per tier', () => {
      const h = make();
      expect(h.provider.modelFor('fast')).not.toBe(h.provider.modelFor('smart'));
    });

    test('an invalid reply is repaired once, with the validation error in the retry', async () => {
      const h = make();
      h.script(
        { kind: 'reply', json: { title: '', count: 'x' }, inputTokens: 10, outputTokens: 5 },
        { kind: 'reply', json: { title: 'fixed', count: 1 }, inputTokens: 20, outputTokens: 6 },
      );
      const result = await h.provider.generateObject(request());
      expect(result.value).toEqual({ title: 'fixed', count: 1 });
      expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 11 });
      expect(h.callCount()).toBe(2);
      const retry = h.turnsOf(1);
      expect(retry.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
      expect(retry[1]?.text).toContain('"count":"x"');
      expect(retry[2]?.text).toContain('title');
      expect(retry[2]?.text).toContain('count');
    });

    test('text that is not JSON is repaired like any invalid reply', async () => {
      const h = make();
      h.script(
        { kind: 'text', text: 'Sure! Here you go' },
        { kind: 'reply', json: { title: 'ok', count: 0 } },
      );
      expect((await h.provider.generateObject(request())).value).toEqual({ title: 'ok', count: 0 });
      expect(h.turnsOf(1)[2]?.text).toContain('not valid JSON');
    });

    test('invalid twice is LLM_INVALID_OUTPUT and not retryable', async () => {
      const h = make();
      h.script(
        { kind: 'reply', json: { nope: true } },
        { kind: 'reply', json: { still: 'wrong' } },
      );
      const error = await failure(() => h.provider.generateObject(request()));
      expect(error.code).toBe('LLM_INVALID_OUTPUT');
      expect(error.retryable).toBe(false);
      expect(error.details).toMatchObject({ schemaName: 'contract_v1' });
      expect(h.callCount()).toBe(2);
    });

    test('429 is LLM_RATE_LIMITED, retryable, with retryAt from the provider delay', async () => {
      const h = make();
      h.script({ kind: 'rate_limit', retryAfterSeconds: 17 });
      const error = await failure(() => h.provider.generateObject(request()));
      expect(error.code).toBe('LLM_RATE_LIMITED');
      expect(error.retryable).toBe(true);
      expect(error.retryAt).toEqual(new Date(NOW.getTime() + 17_000));
      expect(h.callCount()).toBe(1);
    });

    test('401 is LLM_AUTH and not retryable', async () => {
      const h = make();
      h.script({ kind: 'auth' });
      const error = await failure(() => h.provider.generateObject(request()));
      expect(error.code).toBe('LLM_AUTH');
      expect(error.retryable).toBe(false);
    });

    test('5xx is LLM_UNAVAILABLE and retryable', async () => {
      const h = make();
      h.script({ kind: 'server_error' });
      const error = await failure(() => h.provider.generateObject(request()));
      expect(error.code).toBe('LLM_UNAVAILABLE');
      expect(error.retryable).toBe(true);
      expect(error.retryAt).toBeUndefined();
    });

    test('a network failure is LLM_UNAVAILABLE', async () => {
      const h = make();
      h.script({ kind: 'network' });
      expect((await failure(() => h.provider.generateObject(request()))).code).toBe(
        'LLM_UNAVAILABLE',
      );
    });

    test('a refusal is LLM_REFUSED, not retryable and not repaired', async () => {
      const h = make();
      h.script({ kind: 'refusal' });
      const error = await failure(() => h.provider.generateObject(request()));
      expect(error.code).toBe('LLM_REFUSED');
      expect(error.retryable).toBe(false);
      expect(h.callCount()).toBe(1);
    });

    test('works for the smart tier too', async () => {
      const h = make();
      h.script({ kind: 'reply', json: { title: 's', count: 3 } });
      const result = await h.provider.generateObject(request('smart'));
      expect(result.model).toBe(h.provider.modelFor('smart'));
    });

    test('an aborted signal stops before any call with ABORTED', async () => {
      const h = make();
      const controller = new AbortController();
      controller.abort();
      const error = await failure(() =>
        h.provider.generateObject(request('fast', controller.signal)),
      );
      expect(h.callCount()).toBe(0);
      expect(error.code).toBe('ABORTED');
    });
  });
}
