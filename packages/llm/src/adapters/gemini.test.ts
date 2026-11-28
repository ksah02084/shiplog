import { ApiError, FinishReason, type GenerateContentResponse } from '@google/genai';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { describeProviderContract, type Harness, NOW, type Step } from './contract';
import { createGeminiProvider, type GeminiClient, mapGeminiError } from './gemini';

interface Seen {
  params: {
    model: string;
    contents: { role: string; parts: { text: string }[] }[];
    config: Record<string, unknown>;
  };
}

const apiError = (status: number, body: unknown) =>
  new ApiError({ message: JSON.stringify(body), status });

function reply(text: string, tokens = { prompt: 1, output: 1 }, extra: object = {}) {
  return {
    text,
    candidates: [{ finishReason: FinishReason.STOP }],
    usageMetadata: { promptTokenCount: tokens.prompt, candidatesTokenCount: tokens.output },
    ...extra,
  } as unknown as GenerateContentResponse;
}

function run(step: Step): GenerateContentResponse {
  switch (step.kind) {
    case 'reply':
      return reply(JSON.stringify(step.json), {
        prompt: step.inputTokens ?? 1,
        output: step.outputTokens ?? 1,
      });
    case 'text':
      return reply(step.text);
    case 'refusal':
      return reply('', undefined, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } });
    case 'max_tokens':
      return reply('{"title":', undefined, {
        candidates: [{ finishReason: FinishReason.MAX_TOKENS }],
      });
    case 'served':
      return reply(JSON.stringify({ title: 'ok' }), undefined, { modelVersion: step.model });
    case 'rate_limit':
      throw apiError(429, {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.RetryInfo',
              retryDelay: `${step.retryAfterSeconds}s`,
            },
          ],
        },
      });
    case 'auth':
      throw apiError(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'no' } });
    case 'server_error':
      throw apiError(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'busy' } });
    case 'network':
      throw new TypeError('fetch failed');
  }
}

function makeHarness(): Harness & { seen: Seen[] } {
  const steps: Step[] = [];
  const seen: Seen[] = [];
  const client: GeminiClient = {
    models: {
      generateContent: async (params) => {
        seen.push({ params: params as unknown as Seen['params'] });
        const step = steps.shift();
        if (!step) throw new Error('no scripted step');
        return run(step);
      },
    },
  };
  return {
    provider: createGeminiProvider({
      client,
      fastModel: 'gemini-4-hydrogen',
      smartModel: 'gemini-4-neon',
      now: () => NOW,
    }),
    script: (...more) => steps.push(...more),
    turnsOf: (index) =>
      (seen[index]?.params.contents ?? []).map((c) => ({
        role: c.role === 'model' ? 'assistant' : c.role,
        text: c.parts[0]?.text ?? '',
      })),
    callCount: () => seen.length,
    seen,
  };
}

describeProviderContract('gemini', makeHarness);

describe('gemini request shape', () => {
  const schema = z.object({ title: z.string().max(5) });
  const ask = (h: ReturnType<typeof makeHarness>, tier: 'fast' | 'smart') =>
    h.provider.generateObject({
      tier,
      system: 'SYSTEM',
      input: 'INPUT',
      schema,
      schemaName: 's',
      maxOutputTokens: 500,
      effort: 'low',
    });

  test('sends JSON mime type, the JSON schema, the system instruction and a thinking level', async () => {
    const h = makeHarness();
    h.script({ kind: 'reply', json: { title: 'ok' } });
    await ask(h, 'smart');
    const { params } = h.seen[0] as Seen;
    expect(params.model).toBe('gemini-4-neon');
    expect(params.contents).toEqual([{ role: 'user', parts: [{ text: 'INPUT' }] }]);
    expect(params.config).toMatchObject({
      systemInstruction: 'SYSTEM',
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', required: ['title'] },
      thinkingConfig: { thinkingLevel: 'LOW' },
    });
    // Thinking tokens count against the limit, so headroom is added to the caller's budget.
    expect(params.config.maxOutputTokens).toBe(500 + 2048);
    expect(params.config).not.toHaveProperty('temperature');
  });

  test.each([['SAFETY'], ['PROHIBITED_CONTENT'], ['BLOCKLIST'], ['SPII'], ['RECITATION']])(
    'finish reason %s is LLM_REFUSED',
    async (finishReason) => {
      const client: GeminiClient = {
        models: {
          generateContent: async () =>
            ({ text: '', candidates: [{ finishReason }] }) as unknown as GenerateContentResponse,
        },
      };
      const provider = createGeminiProvider({ client, fastModel: 'f', smartModel: 's' });
      await expect(
        provider.generateObject({
          tier: 'fast',
          system: 's',
          input: 'i',
          schema,
          schemaName: 's',
          maxOutputTokens: 10,
          effort: 'low',
        }),
      ).rejects.toMatchObject({ code: 'LLM_REFUSED' });
    },
  );

  test('a MAX_TOKENS finish is LLM_BAD_REQUEST, not a schema failure, and is not repaired', async () => {
    const h = makeHarness();
    h.script({ kind: 'max_tokens' }, { kind: 'reply', json: { title: 'ok' } });
    await expect(ask(h, 'fast')).rejects.toMatchObject({
      code: 'LLM_BAD_REQUEST',
      details: { reason: 'max_tokens' },
    });
    expect(h.callCount()).toBe(1);
  });

  test('output tokens include thinking tokens; servedModel is the reported model version', async () => {
    const client: GeminiClient = {
      models: {
        generateContent: async () =>
          ({
            text: JSON.stringify({ title: 'ok' }),
            candidates: [{ finishReason: FinishReason.STOP }],
            modelVersion: 'gemini-4-hydrogen-001',
            usageMetadata: {
              promptTokenCount: 10,
              candidatesTokenCount: 5,
              thoughtsTokenCount: 40,
            },
          }) as unknown as GenerateContentResponse,
      },
    };
    const provider = createGeminiProvider({
      client,
      fastModel: 'gemini-4-hydrogen',
      smartModel: 's',
    });
    const result = await provider.generateObject({
      tier: 'fast',
      system: 's',
      input: 'i',
      schema,
      schemaName: 's',
      maxOutputTokens: 10,
      effort: 'low',
    });
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 45 });
    expect(result.servedModel).toBe('gemini-4-hydrogen-001');
    expect(result.model).toBe('gemini-4-hydrogen');
  });

  test('a truncated body that still finished with STOP goes through the repair path', async () => {
    const h = makeHarness();
    h.script({ kind: 'text', text: '{"title":' }, { kind: 'reply', json: { title: 'ok' } });
    expect((await ask(h, 'fast')).value).toEqual({ title: 'ok' });
  });
});

describe('mapGeminiError', () => {
  test.each([
    [401, 'LLM_AUTH'],
    [402, 'LLM_AUTH'],
    [403, 'LLM_AUTH'],
    [404, 'LLM_MODEL_UNAVAILABLE'],
    [400, 'LLM_BAD_REQUEST'],
    [500, 'LLM_UNAVAILABLE'],
    [503, 'LLM_UNAVAILABLE'],
    [504, 'LLM_UNAVAILABLE'],
    [429, 'LLM_RATE_LIMITED'],
    [499, 'ABORTED'],
  ])('HTTP %i maps to %s', (status, code) => {
    expect(mapGeminiError(apiError(status, { error: { status: 'X' } }), NOW).code).toBe(code);
  });

  test('an invalid API key (400 with reason API_KEY_INVALID) and billing preconditions are LLM_AUTH', () => {
    const invalidKey = apiError(400, {
      error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] },
    });
    expect(mapGeminiError(invalidKey, NOW).code).toBe('LLM_AUTH');
    const precondition = apiError(400, { error: { status: 'FAILED_PRECONDITION' } });
    expect(mapGeminiError(precondition, NOW).code).toBe('LLM_AUTH');
  });

  test('a 429 without RetryInfo, or with an unparseable body, waits the default 30 seconds', () => {
    const plain = new ApiError({ message: 'not json', status: 429 });
    expect(mapGeminiError(plain, NOW).retryAt).toEqual(new Date(NOW.getTime() + 30_000));
  });

  test('fractional retry delays are understood', () => {
    const error = apiError(429, { error: { details: [{ retryDelay: '1.5s' }] } });
    expect(mapGeminiError(error, NOW).retryAt).toEqual(new Date(NOW.getTime() + 1500));
  });

  test('a plain network error is unavailable; an aborted signal wins', () => {
    expect(mapGeminiError(new TypeError('fetch failed'), NOW).code).toBe('LLM_UNAVAILABLE');
    const controller = new AbortController();
    controller.abort();
    expect(mapGeminiError(new Error('x'), NOW, controller.signal).code).toBe('ABORTED');
  });
});
