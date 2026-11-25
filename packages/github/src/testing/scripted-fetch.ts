import type { EtagCache, EtagEntry } from '../types';

export interface ScriptedRequest {
  method: string;
  url: URL;
  headers: Headers;
  /** Parsed JSON body (GraphQL requests), or null. */
  body: { query?: string; variables?: Record<string, unknown> } | null;
}

export type ScriptedReply =
  | {
      status?: number;
      headers?: Record<string, string>;
      json?: unknown;
    }
  | Error;

/**
 * A `fetch` that answers from a function and records every request. Replies are plain JSON, so
 * recorded GitHub responses can be replayed through the real client.
 */
export function createScriptedFetch(
  reply: (request: ScriptedRequest, index: number) => ScriptedReply,
) {
  const requests: ScriptedRequest[] = [];
  const scriptedFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const entry: ScriptedRequest = {
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      body: text ? JSON.parse(text) : null,
    };
    requests.push(entry);
    const result = reply(entry, requests.length - 1);
    if (result instanceof Error) throw result;
    return new Response(result.json === undefined ? null : JSON.stringify(result.json), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json; charset=utf-8', ...result.headers },
    });
  };
  return { fetch: scriptedFetch, requests };
}

/** An `EtagCache` held in memory, for tests and local runs. */
export function createMemoryEtagCache(): EtagCache & { entries: Map<string, EtagEntry> } {
  const entries = new Map<string, EtagEntry>();
  return {
    entries,
    async get(key) {
      return entries.get(key) ?? null;
    },
    async set(key, entry) {
      entries.set(key, entry);
    },
  };
}
