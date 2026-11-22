import { z } from 'zod';
import { intVar } from './shared';

export const llmEnvShape = {
  LLM_PROVIDER: z
    .enum(['anthropic', 'gemini'], { error: 'must be "anthropic" or "gemini"' })
    .optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  LLM_FAST_MODEL: z.string().optional(),
  LLM_SMART_MODEL: z.string().optional(),
  LLM_CONCURRENCY: intVar(4, 1, 64),
  LLM_MAX_PR_SUMMARIES_PER_RUN: intVar(2000, 0),
  LLM_NARRATIVE_MIN_PRS: intVar(3, 1),
  LLM_MAX_NARRATIVES_PER_RUN: intVar(200, 0),
  LLM_RATE_LIMIT_BUDGET_MS: intVar(1_800_000, 0),
};

type LlmEnv = z.output<z.ZodObject<typeof llmEnvShape>>;

export type LlmProviderName = 'anthropic' | 'gemini';

/**
 * Default model per provider and tier (ARCHITECTURE §8.1, ADR 0004). Anthropic ids are exact and
 * carry no date suffix. Gemini ids were verified against Google's model list, changelog and
 * pricing page on 2026-11-19: `gemini-4-hydrogen` (GA 2026-11-12, $1.50/$7.50 per 1M tokens) is
 * the Flash-class model Google points `gemini-3.8-flash` users to; `gemini-4-neon` (GA 2026-11-18,
 * $3/$15, paid tier only) is the cheapest standing-price GA model Google positions as frontier
 * reasoning (Argon and Carbon go to $4/$20 on 2026-12-01). The list has no Pro-labelled text model.
 */
export const LLM_DEFAULT_MODELS: Readonly<
  Record<LlmProviderName, { fast: string; smart: string }>
> = {
  anthropic: { fast: 'claude-haiku-5-5', smart: 'claude-sonnet-5-5' },
  gemini: { fast: 'gemini-4-hydrogen', smart: 'gemini-4-neon' },
};

const KEY_VAR = {
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
} as const satisfies Record<LlmProviderName, keyof LlmEnv>;

/** Empty strings never reach here (`dropEmpty`), so a key is either absent or non-empty. */
function keyOf(env: LlmEnv, provider: LlmProviderName): string | undefined {
  return provider === 'anthropic' ? env.ANTHROPIC_API_KEY : env.GEMINI_API_KEY;
}

/**
 * The provider selection matrix (ARCHITECTURE §8.1): an explicit `LLM_PROVIDER` wins and needs its
 * own key; otherwise the one key present, Anthropic when both, none = disabled.
 */
export function selectLlmProvider(env: LlmEnv): LlmProviderName | null {
  if (env.LLM_PROVIDER) return env.LLM_PROVIDER;
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.GEMINI_API_KEY) return 'gemini';
  return null;
}

/** Zod refinement: an explicitly selected provider without its key is a `CONFIG_INVALID`. */
export function refineLlmSelection(env: LlmEnv, ctx: z.RefinementCtx): void {
  if (env.LLM_PROVIDER && !keyOf(env, env.LLM_PROVIDER)) {
    ctx.addIssue({
      code: 'custom',
      path: [KEY_VAR[env.LLM_PROVIDER]],
      message: `is required when LLM_PROVIDER is "${env.LLM_PROVIDER}"`,
    });
  }
}

interface LlmBudgets {
  concurrency: number;
  maxPrSummariesPerRun: number;
  narrativeMinPrs: number;
  maxNarrativesPerRun: number;
  /** How long the summarizing stage may wait out provider rate limits before it gives up. */
  rateLimitBudgetMs: number;
}

/** Summaries are off (`provider: null`) or on with one provider, its key and both models. */
export type LlmConfig = LlmBudgets &
  (
    | { provider: null }
    | {
        provider: LlmProviderName;
        apiKey: string;
        fastModel: string;
        smartModel: string;
      }
  );

export function toLlmConfig(env: LlmEnv): LlmConfig {
  const budgets = {
    concurrency: env.LLM_CONCURRENCY,
    maxPrSummariesPerRun: env.LLM_MAX_PR_SUMMARIES_PER_RUN,
    narrativeMinPrs: env.LLM_NARRATIVE_MIN_PRS,
    maxNarrativesPerRun: env.LLM_MAX_NARRATIVES_PER_RUN,
    rateLimitBudgetMs: env.LLM_RATE_LIMIT_BUDGET_MS,
  };
  const provider = selectLlmProvider(env);
  const apiKey = provider === null ? undefined : keyOf(env, provider);
  if (provider === null || apiKey === undefined) return { provider: null, ...budgets };
  const defaults = LLM_DEFAULT_MODELS[provider];
  return {
    provider,
    apiKey,
    fastModel: env.LLM_FAST_MODEL ?? defaults.fast,
    smartModel: env.LLM_SMART_MODEL ?? defaults.smart,
    ...budgets,
  };
}
