import type { z } from 'zod';

export type LlmProviderName = 'anthropic' | 'gemini';
/** `fast` writes the per-PR one-liners; `smart` names clusters and writes narratives. */
export type LlmTier = 'fast' | 'smart';
/** How much the model may think before answering; the cost knob of both adapters. */
export type LlmEffort = 'low' | 'medium';

export interface GenerateObjectRequest<T> {
  tier: LlmTier;
  /** Trusted instructions from a versioned prompt. Stable text only: it is the cached prefix. */
  system: string;
  /** Untrusted content, already wrapped in delimiters by the prompt's input builder. */
  input: string;
  /** Output contract. It is sent to the provider as JSON Schema and enforced again on the reply. */
  schema: z.ZodType<T>;
  /** For error details only, e.g. `pr_summary_v1`. */
  schemaName: string;
  maxOutputTokens: number;
  effort: LlmEffort;
  signal?: AbortSignal;
}

export interface GenerateObjectResult<T> {
  /** Already validated against `schema`. */
  value: T;
  provider: LlmProviderName;
  /** The model id requested for the tier; the cache key and `modelFor` use this one. */
  model: string;
  /** The model that answered: differs from `model` when a server-side fallback served the reply. */
  servedModel: string;
  /** Summed over the repair retry when there was one. */
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Structured, schema-validated generation (ADR 0004, ARCHITECTURE §8.2). No tools, no web access,
 * no streaming. Implementations never log `system` or `input`. Every failure is an `AppError`:
 * `LLM_RATE_LIMITED` (retryable, with `retryAt`), `LLM_UNAVAILABLE` (retryable), `LLM_AUTH`,
 * `LLM_REFUSED`, `LLM_INVALID_OUTPUT` (after one repair retry), or `ABORTED`.
 */
export interface LlmProvider {
  readonly name: LlmProviderName;
  modelFor(tier: LlmTier): string;
  generateObject<T>(req: GenerateObjectRequest<T>): Promise<GenerateObjectResult<T>>;
}
