import { AppError } from '@shiplog/core';
import type { GenerateObjectRequest } from './provider';

/** One message of the exchange. The first is always the user input. */
export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

export interface RawReply {
  text: string;
  inputTokens: number;
  /** Includes thinking tokens, which are billed as output. */
  outputTokens: number;
  /** The model that answered, when the provider says so. */
  servedModel?: string;
}

/**
 * Extra output tokens added to the caller's budget per effort level: thinking tokens count against
 * `max_tokens` / `maxOutputTokens` on both providers, so the answer must not be squeezed out.
 */
export const THINKING_HEADROOM = { low: 2048, medium: 4096 } as const;

/** What an adapter supplies: one model call for a list of turns. Throws mapped `AppError`s. */
export type SendTurns = (turns: readonly Turn[]) => Promise<RawReply>;

const MAX_ISSUE_CHARS = 1000;

type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

function parseReply<T>(text: string, schema: GenerateObjectRequest<T>['schema']): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'The reply was not valid JSON.' };
  }
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  const issues = result.error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  return { ok: false, problem: issues.slice(0, MAX_ISSUE_CHARS) };
}

const repairTurn = (problem: string): Turn => ({
  role: 'user',
  content: `Your previous reply did not match the required JSON schema (${problem}). Reply again with only a corrected JSON object that satisfies the schema.`,
});

/**
 * The shared validate-and-repair loop (ARCHITECTURE §8.2): parse and validate the reply with the
 * request's Zod schema; when that fails, ask once more including the validation error; a second
 * failure is `LLM_INVALID_OUTPUT`. Token usage is summed over both attempts.
 */
export async function generateValidated<T>(
  req: GenerateObjectRequest<T>,
  send: SendTurns,
): Promise<{
  value: T;
  usage: { inputTokens: number; outputTokens: number };
  servedModel: string | undefined;
}> {
  const first: Turn = { role: 'user', content: req.input };
  const usage = { inputTokens: 0, outputTokens: 0 };
  let turns: Turn[] = [first];
  let lastProblem = '';
  let servedModel: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (req.signal?.aborted) throw new AppError('ABORTED', 'request aborted');
    const reply = await send(turns);
    usage.inputTokens += reply.inputTokens;
    usage.outputTokens += reply.outputTokens;
    servedModel = reply.servedModel ?? servedModel;
    const parsed = parseReply(reply.text, req.schema);
    if (parsed.ok) return { value: parsed.value, usage, servedModel };
    lastProblem = parsed.problem;
    // An assistant turn may not be empty.
    turns = [
      first,
      { role: 'assistant', content: reply.text === '' ? '(empty reply)' : reply.text },
      repairTurn(parsed.problem),
    ];
  }
  throw new AppError('LLM_INVALID_OUTPUT', 'the model output did not match the schema twice', {
    details: { schemaName: req.schemaName, problem: lastProblem },
  });
}
