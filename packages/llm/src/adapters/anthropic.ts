/**
 * Anthropic adapter (`@anthropic-ai/sdk` 1.10.0). API facts verified against the Claude API
 * reference docs, 2026-11:
 *
 * - Structured output: `output_config.format = { type: 'json_schema', schema }`, built with the
 *   SDK's `zodOutputFormat` (it folds JSON Schema keywords the API does not support, such as
 *   `maxLength`, into field descriptions). The reply text is parsed and validated by our own Zod
 *   schema (`generateValidated`), which also owns the single repair retry. No assistant prefill
 *   and no `temperature`/`top_p`/`top_k` (all 400 on Haiku 5.5 and Sonnet 5.5).
 * - Cost: `output_config.effort` is set explicitly (Haiku 5.5 defaults to `medium`). `thinking` is
 *   never sent: `{ type: 'disabled' }` is a 400 on Sonnet 5.5. Thinking tokens count against
 *   `max_tokens`, so a headroom is added to the caller's budget; a `max_tokens` stop is reported as
 *   `LLM_BAD_REQUEST` (a budget problem, not a schema failure) and is not repaired.
 * - Refusals arrive as HTTP 200 with `stop_reason: 'refusal'` and are checked before the content
 *   is read. Models on `FALLBACK_MODELS` (Sonnet 5.5, Opus 5.x, Fable and Mythos, per the refusal
 *   docs) go through `client.beta.messages.create` with beta `server-side-fallback-2026-07-01` and
 *   `fallbacks: 'default'`; structured output works on the beta endpoint unchanged. Any other
 *   model, Haiku 5.5 included (a fallback list is a 400 there), uses the plain endpoint and a
 *   refusal is final for that item. The choice is by model id, not by tier, so a model override
 *   cannot send a header the model rejects. `servedModel` comes from `response.model` and the
 *   `fallback_message` entry of `usage.iterations`.
 * - Caching: the stable system prompt is the first block with `cache_control: ephemeral`; the
 *   per-item data follows it in the user turn. Nothing volatile is ever put in the system prompt.
 * - Retries and backoff belong to the pipeline (BullMQ + `retryAt`), so the SDK client is created
 *   with `maxRetries: 0` (see `createAnthropicProvider` callers).
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { AppError } from '@shiplog/core';
import { generateValidated, type RawReply, THINKING_HEADROOM, type Turn } from '../generate';
import type {
  GenerateObjectRequest,
  GenerateObjectResult,
  LlmProvider,
  LlmTier,
} from '../provider';
import { retryAtFrom } from '../retry-after';

/** Server-side refusal fallback beta (ARCHITECTURE §8.2, Anthropic refusals docs). */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Models that accept `fallbacks`; Haiku 5.5 has no server-side fallback and 400s on it. */
export const FALLBACK_MODELS: ReadonlySet<string> = new Set([
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-mythos-5-2',
  'claude-mythos-5-1',
]);

interface RequestOptions {
  signal?: AbortSignal;
}

/** The part of `Anthropic` the adapter calls, so tests can inject a fake. */
export interface AnthropicClient {
  messages: {
    create(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: RequestOptions,
    ): PromiseLike<Anthropic.Message>;
  };
  beta: {
    messages: {
      create(
        params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming,
        options?: RequestOptions,
      ): PromiseLike<Anthropic.Beta.Messages.BetaMessage>;
    };
  };
}

export interface AnthropicProviderOptions {
  client: AnthropicClient;
  fastModel: string;
  smartModel: string;
  /** For `retryAt`; defaults to the wall clock. */
  now?: () => Date;
}

const header = (headers: Headers | undefined, name: string): string | null =>
  headers?.get(name) ?? null;

/**
 * SDK error classes to `AppError`s, most specific first (never by message text). Credential,
 * billing (402) and permission errors repeat for every item: `LLM_AUTH`, which disables summaries
 * for the run. 404 is a missing model: `LLM_MODEL_UNAVAILABLE`, scoped to a tier by the stage.
 * 400, 413 and 422 are `LLM_BAD_REQUEST`.
 */
export function mapAnthropicError(error: unknown, now: Date): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Anthropic.APIUserAbortError) {
    return new AppError('ABORTED', 'request aborted', { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    // Includes `APIConnectionTimeoutError`.
    return new AppError('LLM_UNAVAILABLE', 'could not reach the provider', { cause: error });
  }
  if (error instanceof Anthropic.NotFoundError) {
    // An unknown model, or one the organization may not use (the API answers both with 404).
    return new AppError('LLM_MODEL_UNAVAILABLE', 'the model was not found (404)', {
      cause: error,
      details: { status: error.status },
    });
  }
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError ||
    // Billing problems repeat for every request, like a bad key.
    error instanceof Anthropic.PaymentRequiredError
  ) {
    return new AppError('LLM_AUTH', `provider rejected the request (${error.status})`, {
      cause: error,
      details: { status: error.status },
    });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AppError('LLM_RATE_LIMITED', 'provider rate limit', {
      cause: error,
      retryAt: retryAtFrom(header(error.headers, 'retry-after'), now),
    });
  }
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.ContentTooLargeError ||
    error instanceof Anthropic.UnprocessableEntityError
  ) {
    // The request itself was refused: not the model's output, so never cached as `invalid`.
    return new AppError('LLM_BAD_REQUEST', `provider rejected the request (${error.status})`, {
      cause: error,
      details: { status: error.status },
    });
  }
  if (
    error instanceof Anthropic.InternalServerError || // 5xx, including 529 overloaded
    error instanceof Anthropic.RequestTimeoutError ||
    error instanceof Anthropic.ConflictError
  ) {
    return new AppError('LLM_UNAVAILABLE', `provider error (${error.status})`, {
      cause: error,
      details: { status: error.status },
    });
  }
  if (error instanceof Anthropic.APIError) {
    return new AppError('INTERNAL', `unexpected provider status ${error.status ?? 'none'}`, {
      cause: error,
    });
  }
  return new AppError('INTERNAL', 'unexpected error calling the provider', { cause: error });
}

const toMessages = (turns: readonly Turn[]): Anthropic.MessageParam[] =>
  turns.map((turn) => ({ role: turn.role, content: turn.content }));

interface ReplyLike {
  model?: string;
  stop_reason: string | null;
  content: readonly { type: string }[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    iterations?: readonly { type: string; model?: string | null }[] | null;
  };
}

/** The answering model: the last `fallback_message` of `usage.iterations`, else `response.model`. */
function servedModelOf(reply: ReplyLike): string | undefined {
  const fallback = reply.usage.iterations?.findLast((entry) => entry.type === 'fallback_message');
  return fallback?.model ?? reply.model ?? undefined;
}

/** `stop_reason` is checked before the content is read; only text blocks carry the JSON. */
function toRawReply(reply: ReplyLike): RawReply {
  if (reply.stop_reason === 'refusal') {
    throw new AppError('LLM_REFUSED', 'the model declined to answer');
  }
  if (reply.stop_reason === 'max_tokens') {
    throw new AppError('LLM_BAD_REQUEST', 'the output hit the token limit', {
      details: { reason: 'max_tokens' },
    });
  }
  let text = '';
  for (const block of reply.content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      text += block.text;
    }
  }
  return {
    text,
    inputTokens: reply.usage.input_tokens,
    outputTokens: reply.usage.output_tokens,
    servedModel: servedModelOf(reply),
  };
}

export function createAnthropicProvider(opts: AnthropicProviderOptions): LlmProvider {
  const { client } = opts;
  const now = opts.now ?? (() => new Date());
  const modelFor = (tier: LlmTier): string => (tier === 'fast' ? opts.fastModel : opts.smartModel);

  async function generateObject<T>(
    req: GenerateObjectRequest<T>,
  ): Promise<GenerateObjectResult<T>> {
    const model = modelFor(req.tier);
    const send = async (turns: readonly Turn[]): Promise<RawReply> => {
      const params = {
        model,
        max_tokens: req.maxOutputTokens + THINKING_HEADROOM[req.effort],
        system: [
          {
            type: 'text' as const,
            text: req.system,
            cache_control: { type: 'ephemeral' as const },
          },
        ],
        messages: toMessages(turns),
        output_config: { effort: req.effort, format: zodOutputFormat(req.schema) },
      };
      const options = req.signal ? { signal: req.signal } : undefined;
      try {
        const reply = FALLBACK_MODELS.has(model)
          ? await client.beta.messages.create(
              { ...params, betas: [FALLBACK_BETA], fallbacks: 'default' },
              options,
            )
          : await client.messages.create(params, options);
        return toRawReply(reply);
      } catch (error) {
        throw mapAnthropicError(error, now());
      }
    };
    const { value, usage, servedModel } = await generateValidated(req, send);
    return { value, provider: 'anthropic', model, servedModel: servedModel ?? model, usage };
  }

  return { name: 'anthropic', modelFor, generateObject };
}

/** The real SDK client: no SDK retries (the pipeline owns them) and a bounded request time. */
export function createAnthropicClient(apiKey: string): AnthropicClient {
  return new Anthropic({ apiKey, maxRetries: 0, timeout: 120_000 });
}
