import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  type AnthropicClient,
  createAnthropicClient,
  createAnthropicProvider,
  mapAnthropicError,
} from './anthropic';
import { describeProviderContract, type Harness, NOW, type Step } from './contract';

interface Seen {
  endpoint: 'messages' | 'beta';
  params: Record<string, unknown>;
}

function textMessage(
  text: string,
  usage: object = { input_tokens: 1, output_tokens: 1 },
  stop = 'end_turn',
  model = 'x',
) {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model,
    content: stop === 'refusal' ? [] : [{ type: 'text', text }],
    stop_reason: stop,
    usage,
  };
}

function toResult(step: Step): unknown {
  switch (step.kind) {
    case 'reply':
      return textMessage(JSON.stringify(step.json), {
        input_tokens: step.inputTokens ?? 1,
        output_tokens: step.outputTokens ?? 1,
      });
    case 'text':
      return textMessage(step.text);
    case 'refusal':
      return textMessage('', undefined, 'refusal');
    case 'max_tokens':
      return textMessage('{"title":', undefined, 'max_tokens');
    case 'served':
      return textMessage(
        JSON.stringify({ title: 'ok' }),
        {
          input_tokens: 1,
          output_tokens: 1,
          iterations: step.iteration ? [{ type: 'fallback_message', model: step.iteration }] : null,
        },
        'end_turn',
        step.model,
      );
    case 'rate_limit':
      throw Anthropic.APIError.generate(
        429,
        { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } },
        'slow down',
        new Headers({ 'retry-after': String(step.retryAfterSeconds) }),
      );
    case 'auth':
      throw Anthropic.APIError.generate(
        401,
        { type: 'error', error: { type: 'authentication_error', message: 'bad key' } },
        'bad key',
        new Headers(),
      );
    case 'server_error':
      throw Anthropic.APIError.generate(
        529,
        { type: 'error', error: { type: 'overloaded_error', message: 'busy' } },
        'busy',
        new Headers(),
      );
    case 'network':
      throw new Anthropic.APIConnectionError({ message: 'connection reset' });
  }
}

function makeHarness(
  fastModel = 'claude-haiku-5-5',
  smartModel = 'claude-sonnet-5-5',
): Harness & { seen: Seen[] } {
  const steps: Step[] = [];
  const seen: Seen[] = [];
  const next = async (endpoint: Seen['endpoint'], params: unknown) => {
    seen.push({ endpoint, params: params as Record<string, unknown> });
    const step = steps.shift();
    if (!step) throw new Error('no scripted step');
    return toResult(step);
  };
  const client = {
    messages: { create: (params: unknown) => next('messages', params) },
    beta: { messages: { create: (params: unknown) => next('beta', params) } },
  } as unknown as AnthropicClient;
  return {
    provider: createAnthropicProvider({
      client,
      fastModel,
      smartModel,
      now: () => NOW,
    }),
    script: (...more) => steps.push(...more),
    turnsOf: (index) =>
      ((seen[index]?.params.messages ?? []) as { role: string; content: string }[]).map((m) => ({
        role: m.role,
        text: m.content,
      })),
    callCount: () => seen.length,
    seen,
  };
}

describeProviderContract('anthropic', makeHarness);

describe('anthropic request shape', () => {
  const schema = z.object({ title: z.string().max(5) });
  const ask = (h: ReturnType<typeof makeHarness>, tier: 'fast' | 'smart') =>
    h.provider.generateObject({
      tier,
      system: 'SYSTEM',
      input: 'INPUT',
      schema,
      schemaName: 's',
      maxOutputTokens: 777,
      effort: 'medium',
    });

  test('fast tier: plain endpoint, JSON-schema output_config, effort, cached system prompt first', async () => {
    const h = makeHarness();
    h.script({ kind: 'reply', json: { title: 'ok' } });
    await ask(h, 'fast');
    const call = h.seen[0];
    expect(call?.endpoint).toBe('messages');
    const params = call?.params as Record<string, unknown>;
    expect(params.model).toBe('claude-haiku-5-5');
    // Thinking tokens count against max_tokens: medium effort adds 4096.
    expect(params.max_tokens).toBe(777 + 4096);
    expect(params.system).toEqual([
      { type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } },
    ]);
    expect(params.messages).toEqual([{ role: 'user', content: 'INPUT' }]);
    const config = params.output_config as {
      effort: string;
      format: { type: string; schema: unknown };
    };
    expect(config.effort).toBe('medium');
    expect(config.format.type).toBe('json_schema');
    expect(config.format.schema).toMatchObject({ type: 'object', required: ['title'] });
    // Parameters that are a 400 on these models are never sent.
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'thinking', 'fallbacks', 'betas']) {
      expect(params).not.toHaveProperty(forbidden);
    }
  });

  test('smart tier: beta endpoint with the server-side fallback beta and default fallbacks', async () => {
    const h = makeHarness();
    h.script({ kind: 'reply', json: { title: 'ok' } });
    await ask(h, 'smart');
    expect(h.seen[0]?.endpoint).toBe('beta');
    expect(h.seen[0]?.params).toMatchObject({
      model: 'claude-sonnet-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    expect(h.seen[0]?.params).not.toHaveProperty('thinking');
  });

  test('a repair retry ends with a user turn, never an assistant prefill', async () => {
    const h = makeHarness();
    h.script(
      { kind: 'reply', json: { title: 'far too long' } },
      { kind: 'reply', json: { title: 'ok' } },
    );
    await ask(h, 'fast');
    const messages = h.seen[1]?.params.messages as { role: string }[];
    expect(messages.at(-1)?.role).toBe('user');
  });

  test('a final refusal on the smart tier (after server-side fallbacks) is LLM_REFUSED', async () => {
    const h = makeHarness();
    h.script({ kind: 'refusal' });
    await expect(ask(h, 'smart')).rejects.toMatchObject({ code: 'LLM_REFUSED' });
  });

  test.each([
    ['claude-sonnet-5-5', 'beta'],
    ['claude-opus-5-5', 'beta'],
    ['claude-fable-5-2', 'beta'],
    ['claude-haiku-5-5', 'messages'],
    ['claude-haiku-4-5', 'messages'],
    ['some-custom-model', 'messages'],
  ])(
    'the fallback beta follows the model id, not the tier: %s uses %s',
    async (model, endpoint) => {
      const h = makeHarness(model, model);
      h.script({ kind: 'reply', json: { title: 'ok' } }, { kind: 'reply', json: { title: 'ok' } });
      await ask(h, 'fast');
      await ask(h, 'smart');
      expect(h.seen.map((c) => c.endpoint)).toEqual([endpoint, endpoint]);
      if (endpoint === 'messages') {
        for (const c of h.seen) expect(c.params).not.toHaveProperty('fallbacks');
      }
    },
  );

  test('a max_tokens stop is LLM_BAD_REQUEST, not a schema failure, and is not repaired', async () => {
    const h = makeHarness();
    h.script({ kind: 'max_tokens' }, { kind: 'reply', json: { title: 'ok' } });
    await expect(ask(h, 'fast')).rejects.toMatchObject({
      code: 'LLM_BAD_REQUEST',
      details: { reason: 'max_tokens' },
    });
    expect(h.callCount()).toBe(1);
  });

  test('servedModel is the requested model, response.model, or the fallback iteration', async () => {
    const h = makeHarness();
    h.script(
      { kind: 'served', model: 'claude-sonnet-5-5' },
      { kind: 'served', model: 'claude-sonnet-5-5', iteration: 'claude-opus-4-8' },
    );
    expect((await ask(h, 'smart')).servedModel).toBe('claude-sonnet-5-5');
    expect((await ask(h, 'smart')).servedModel).toBe('claude-opus-4-8');
  });

  test('the real client is created without SDK retries', () => {
    const client = createAnthropicClient('test-key') as unknown as { maxRetries: number };
    expect(client.maxRetries).toBe(0);
  });
});

describe('mapAnthropicError', () => {
  const make = (status: number, headers = new Headers()) =>
    Anthropic.APIError.generate(
      status,
      { type: 'error', error: { type: 'x', message: 'm' } },
      'm',
      headers,
    );

  test.each([
    [401, 'LLM_AUTH'],
    [402, 'LLM_AUTH'],
    [403, 'LLM_AUTH'],
    [404, 'LLM_MODEL_UNAVAILABLE'],
    [400, 'LLM_BAD_REQUEST'],
    [413, 'LLM_BAD_REQUEST'],
    [422, 'LLM_BAD_REQUEST'],
    [408, 'LLM_UNAVAILABLE'],
    [500, 'LLM_UNAVAILABLE'],
    [503, 'LLM_UNAVAILABLE'],
    [529, 'LLM_UNAVAILABLE'],
    [429, 'LLM_RATE_LIMITED'],
  ])('status %i maps to %s', (status, code) => {
    expect(mapAnthropicError(make(status), NOW).code).toBe(code);
  });

  test('a rate limit without retry-after waits a default 30 seconds', () => {
    const error = mapAnthropicError(make(429), NOW);
    expect(error.retryAt).toEqual(new Date(NOW.getTime() + 30_000));
  });

  test('retry-after may be an HTTP date', () => {
    const at = new Date(NOW.getTime() + 90_000);
    const error = mapAnthropicError(
      make(429, new Headers({ 'retry-after': at.toUTCString() })),
      NOW,
    );
    expect(error.retryAt).toEqual(at);
  });

  test('timeouts and aborts', () => {
    expect(mapAnthropicError(new Anthropic.APIConnectionTimeoutError(), NOW).code).toBe(
      'LLM_UNAVAILABLE',
    );
    expect(mapAnthropicError(new Anthropic.APIUserAbortError(), NOW).code).toBe('ABORTED');
    expect(mapAnthropicError(new TypeError('bug'), NOW).code).toBe('INTERNAL');
  });
});
