import { sha256Hex } from '@shiplog/core';
import type { z } from 'zod';
import type { LlmEffort, LlmTier } from '../provider';

/** A versioned prompt (ARCHITECTURE §8.3). Any change to `system`, `buildInput` or `schema` bumps the version. */
export interface Prompt<Data, Output> {
  /** `<id>@<N>`, stored with every output. One constant in `@shiplog/core`, which the web app also reads. */
  promptVersion: string;
  tier: LlmTier;
  effort: LlmEffort;
  /** Trusted, stable text: no ids, dates or other per-item content (it is the cached prefix). */
  system: string;
  schema: z.ZodType<Output>;
  schemaName: string;
  maxOutputTokens: number;
  /** Deterministic text for `data`, with the untrusted parts delimited and length-capped. */
  buildInput(data: Data): string;
}

/** `sha256(prompt_version + built input)`; the built input is canonical (fixed key order). */
export const hashInput = (promptVersion: string, input: string): string =>
  sha256Hex(`${promptVersion}\n${input}`);

/** `llm_cache.cache_key`: `sha256(purpose|prompt_version|model|input_hash)` (DATA_MODEL §6). */
export const llmCacheKey = (
  purpose: 'person_narrative' | 'cluster_name',
  promptVersion: string,
  model: string,
  inputHash: string,
): string => sha256Hex(`${purpose}|${promptVersion}|${model}|${inputHash}`);
