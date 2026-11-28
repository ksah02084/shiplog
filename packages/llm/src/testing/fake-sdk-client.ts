import Anthropic from '@anthropic-ai/sdk';
import type { AnthropicClient } from '../adapters/anthropic';

/**
 * A fake Anthropic SDK client whose every call fails with the SDK's own error class for `status`,
 * carrying `message` and `headers`, for tests of error mapping and logging. No network.
 */
export function createFailingAnthropicClient(failure: {
  status: number;
  message: string;
  headers?: Record<string, string>;
}): AnthropicClient {
  const fail = async (): Promise<never> => {
    throw Anthropic.APIError.generate(
      failure.status,
      { type: 'error', error: { type: 'api_error', message: failure.message } },
      failure.message,
      new Headers(failure.headers),
    );
  };
  return { messages: { create: fail }, beta: { messages: { create: fail } } };
}
