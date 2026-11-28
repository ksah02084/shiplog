/**
 * Gemini adapter (`@google/genai` 3.6.1, Gemini Developer API via `models.generateContent`).
 * Model ids and API facts verified on 2026-11-19 against Google's model list, changelog,
 * structured-output, thinking and API-errors pages (aistudio.google.com/docs, formerly
 * ai.google.dev/gemini-api/docs) and the SDK's own type definitions:
 *
 * - Defaults (in `@shiplog/config`): fast `gemini-4-hydrogen` (GA 2026-11-12, $1.50/$7.50 per 1M
 *   tokens; Google's migration target from `gemini-3.8-flash`); smart `gemini-4-neon` (GA
 *   2026-11-18, $3/$15, paid tier only; the cheapest standing-price GA model positioned for
 *   frontier reasoning, since `gemini-4-argon` and `gemini-4-carbon` go to $4/$20 on 2026-12-01).
 *   The list has no stable text model labelled Pro: `gemini-3.1-pro-preview` is a preview and
 *   `gemini-2.5-pro` is deprecated. See ADR 0004 "Defaults".
 * - Structured output: `config.responseMimeType = 'application/json'` plus
 *   `config.responseJsonSchema = z.toJSONSchema(schema)` (standard JSON Schema; unsupported
 *   keywords are ignored by the model). The reply is validated again by our Zod schema, which
 *   also owns the single repair retry.
 * - Cost: `config.thinkingConfig.thinkingLevel` (`low` / `medium`; thinking cannot be disabled on
 *   Gemini 4). `maxOutputTokens` includes thinking tokens, so a fixed headroom is added to the
 *   caller's budget; a MAX_TOKENS finish is `LLM_BAD_REQUEST`, not a schema failure.
 * - Safety: a `promptFeedback.blockReason`, or a candidate finish reason of SAFETY,
 *   PROHIBITED_CONTENT, BLOCKLIST, SPII or RECITATION, is `LLM_REFUSED`.
 * - Errors: the SDK throws `ApiError` with the HTTP `status` and the JSON error body as message
 *   (`error.status` string, `error.details[]` with `RetryInfo.retryDelay` and `ErrorInfo.reason`).
 *   429 = `RESOURCE_EXHAUSTED`; 403 = `PERMISSION_DENIED`; an invalid API key comes back as 400
 *   with `ErrorInfo.reason = 'API_KEY_INVALID'`; 500/503/504 are transient.
 * - The SDK retries nothing unless `httpOptions.retryOptions` is set, so retries stay with the
 *   pipeline.
 */

import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { ApiError, FinishReason, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { AppError } from '@shiplog/core';
import { z } from 'zod';
import { generateValidated, type RawReply, THINKING_HEADROOM, type Turn } from '../generate';
import type {
  GenerateObjectRequest,
  GenerateObjectResult,
  LlmEffort,
  LlmProvider,
  LlmTier,
} from '../provider';
import { retryAtFrom } from '../retry-after';

/** The part of `GoogleGenAI` the adapter calls, so tests can inject a fake. */
export interface GeminiClient {
  models: {
    generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
  };
}

export interface GeminiProviderOptions {
  client: GeminiClient;
  fastModel: string;
  smartModel: string;
  /** For `retryAt`; defaults to the wall clock. */
  now?: () => Date;
}

const THINKING_LEVEL: Record<LlmEffort, ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
};

const BLOCKING_FINISH_REASONS: ReadonlySet<string> = new Set([
  FinishReason.SAFETY,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.BLOCKLIST,
  FinishReason.SPII,
  FinishReason.RECITATION,
]);

const ErrorBodySchema = z.object({
  error: z
    .object({
      status: z.string().optional(),
      details: z
        .array(
          z.object({
            retryDelay: z.string().optional(),
            reason: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** `ApiError.message` is the JSON body of the failed response; anything else yields nothing. */
function parseErrorBody(error: ApiError): z.infer<typeof ErrorBodySchema>['error'] {
  try {
    return ErrorBodySchema.safeParse(JSON.parse(error.message)).data?.error;
  } catch {
    return undefined;
  }
}

/** SDK errors to `AppError`s by HTTP status and the structured error body, never message text. */
export function mapGeminiError(error: unknown, now: Date, signal?: AbortSignal): AppError {
  if (error instanceof AppError) return error;
  if (signal?.aborted) return new AppError('ABORTED', 'request aborted', { cause: error });
  if (!(error instanceof ApiError)) {
    // The SDK reports network failures and timeouts as plain errors.
    return new AppError('LLM_UNAVAILABLE', 'could not reach the provider', { cause: error });
  }
  const body = parseErrorBody(error);
  const { status } = error;
  const details = { status };
  const reasons = body?.details?.flatMap((d) => (d.reason ? [d.reason] : [])) ?? [];
  if (status === 404) {
    return new AppError('LLM_MODEL_UNAVAILABLE', 'the model was not found (404)', {
      cause: error,
      details,
    });
  }
  if (reasons.includes('API_KEY_INVALID') || [401, 402, 403].includes(status)) {
    return new AppError('LLM_AUTH', `provider rejected the request (${status})`, {
      cause: error,
      details,
    });
  }
  if (status === 429) {
    const retryDelay = body?.details?.find((d) => d.retryDelay)?.retryDelay;
    return new AppError('LLM_RATE_LIMITED', 'provider rate limit', {
      cause: error,
      retryAt: retryAtFrom(retryDelay, now),
      details,
    });
  }
  if (status === 400 && body?.status === 'FAILED_PRECONDITION') {
    // Billing or region problems repeat for every item.
    return new AppError('LLM_AUTH', 'provider rejected the request (400)', {
      cause: error,
      details,
    });
  }
  if (status === 400 || status === 413 || status === 422) {
    return new AppError('LLM_BAD_REQUEST', `provider rejected the request (${status})`, {
      cause: error,
      details,
    });
  }
  if (status === 499) return new AppError('ABORTED', 'request aborted', { cause: error });
  if (status === 408 || status >= 500) {
    return new AppError('LLM_UNAVAILABLE', `provider error (${status})`, { cause: error, details });
  }
  return new AppError('INTERNAL', `unexpected provider status ${status}`, { cause: error });
}

const toContents = (turns: readonly Turn[]): GenerateContentParameters['contents'] =>
  turns.map((turn) => ({
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: turn.content }],
  }));

/** Blocks are checked before the text is read, like `stop_reason` on the Anthropic side. */
function toRawReply(reply: GenerateContentResponse): RawReply {
  if (reply.candidates?.[0]?.finishReason === FinishReason.MAX_TOKENS) {
    throw new AppError('LLM_BAD_REQUEST', 'the output hit the token limit', {
      details: { reason: 'max_tokens' },
    });
  }
  if (reply.promptFeedback?.blockReason) {
    throw new AppError('LLM_REFUSED', 'the prompt was blocked', {
      details: { blockReason: reply.promptFeedback.blockReason },
    });
  }
  const finishReason = reply.candidates?.[0]?.finishReason;
  if (finishReason && BLOCKING_FINISH_REASONS.has(finishReason)) {
    throw new AppError('LLM_REFUSED', 'the reply was blocked', { details: { finishReason } });
  }
  return {
    text: reply.text ?? '',
    inputTokens: reply.usageMetadata?.promptTokenCount ?? 0,
    // Thinking tokens are billed as output.
    outputTokens:
      (reply.usageMetadata?.candidatesTokenCount ?? 0) +
      (reply.usageMetadata?.thoughtsTokenCount ?? 0),
    servedModel: reply.modelVersion,
  };
}

export function createGeminiProvider(opts: GeminiProviderOptions): LlmProvider {
  const { client } = opts;
  const now = opts.now ?? (() => new Date());
  const modelFor = (tier: LlmTier): string => (tier === 'fast' ? opts.fastModel : opts.smartModel);

  async function generateObject<T>(
    req: GenerateObjectRequest<T>,
  ): Promise<GenerateObjectResult<T>> {
    const model = modelFor(req.tier);
    const responseJsonSchema = z.toJSONSchema(req.schema);
    const send = async (turns: readonly Turn[]): Promise<RawReply> => {
      try {
        const reply = await client.models.generateContent({
          model,
          contents: toContents(turns),
          config: {
            systemInstruction: req.system,
            responseMimeType: 'application/json',
            responseJsonSchema,
            maxOutputTokens: req.maxOutputTokens + THINKING_HEADROOM[req.effort],
            thinkingConfig: { thinkingLevel: THINKING_LEVEL[req.effort] },
            abortSignal: req.signal,
          },
        });
        return toRawReply(reply);
      } catch (error) {
        throw mapGeminiError(error, now(), req.signal);
      }
    };
    const { value, usage, servedModel } = await generateValidated(req, send);
    return { value, provider: 'gemini', model, servedModel: servedModel ?? model, usage };
  }

  return { name: 'gemini', modelFor, generateObject };
}

/** The real SDK client: no SDK retries (the pipeline owns them) and a bounded request time. */
export function createGeminiClient(apiKey: string): GeminiClient {
  return new GoogleGenAI({ apiKey, httpOptions: { timeout: 120_000 } });
}
