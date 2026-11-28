import { createAnthropicClient, createAnthropicProvider } from './adapters/anthropic';
import { createGeminiClient, createGeminiProvider } from './adapters/gemini';
import type { LlmProvider, LlmProviderName } from './provider';

/** The resolved provider settings of `@shiplog/config` (ARCHITECTURE §8.1). */
export interface LlmProviderConfig {
  provider: LlmProviderName;
  apiKey: string;
  fastModel: string;
  smartModel: string;
}

/** The configured provider, or null when summaries are disabled. Only apps call this. */
export function createLlmProvider(config: LlmProviderConfig | null): LlmProvider | null {
  if (config === null) return null;
  const models = { fastModel: config.fastModel, smartModel: config.smartModel };
  return config.provider === 'anthropic'
    ? createAnthropicProvider({ client: createAnthropicClient(config.apiKey), ...models })
    : createGeminiProvider({ client: createGeminiClient(config.apiKey), ...models });
}
