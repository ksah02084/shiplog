import { AppError } from '@shiplog/core';
import { DATA_CLOSE, DATA_OPEN } from '../prompts/untrusted';
import type {
  GenerateObjectRequest,
  GenerateObjectResult,
  LlmProvider,
  LlmProviderName,
  LlmTier,
} from '../provider';

/** One recorded `generateObject` call. `data` is the parsed untrusted block of `input`. */
export interface FakeCall {
  tier: LlmTier;
  schemaName: string;
  model: string;
  system: string;
  input: string;
  data: Record<string, unknown>;
}

export interface FakeProviderOptions {
  name?: LlmProviderName;
  fastModel?: string;
  smartModel?: string;
  /** The model reported as having answered; defaults to the requested one (no fallback). */
  servedModel?: string;
  /**
   * The reply for a call: an object to validate and return, or a thrown `AppError`. Receives the
   * deterministic default so a test can change only what it cares about.
   */
  respond?: (call: FakeCall, fallback: unknown) => unknown;
}

export interface FakeProvider extends LlmProvider {
  /** Every call so far, in order. */
  readonly calls: readonly FakeCall[];
}

const clip = (text: string, max: number): string =>
  text.length <= max ? text : text.slice(0, max);

function readData(input: string): Record<string, unknown> {
  const start = input.indexOf(DATA_OPEN);
  const end = input.lastIndexOf(DATA_CLOSE);
  if (start < 0 || end < 0) return {};
  return JSON.parse(input.slice(start + DATA_OPEN.length, end)) as Record<string, unknown>;
}

/** Deterministic replies shaped like the real prompts' outputs. The PR kind is always `feat`. */
function defaultReply(call: FakeCall): unknown {
  const { data } = call;
  switch (call.schemaName) {
    case 'pr_summary_v1':
      return {
        one_line: clip(`Summary of ${String(data.title ?? 'a change')}`, 120),
        kind: 'feat',
        areas: ['core'],
      };
    case 'cluster_name_v1':
      return { name: clip(`${String(data.module ?? 'Work')} improvements`, 60) };
    case 'person_narrative_v1': {
      const prs = ((data.pull_requests ?? []) as { pr: number }[]).map((pr) => pr.pr);
      const first = prs.slice(0, 2);
      return {
        headline: { text: `Delivered ${prs.length} merged pull requests`, prs: first },
        themes: [{ title: 'Core work', description: 'Steady delivery.', prs: first }],
        notable: [],
      };
    }
    default:
      return {};
  }
}

/** An in-memory `LlmProvider` for tests: no network, deterministic, and it records its calls. */
export function createFakeProvider(opts: FakeProviderOptions = {}): FakeProvider {
  const name = opts.name ?? 'anthropic';
  const models = { fast: opts.fastModel ?? 'fake-fast', smart: opts.smartModel ?? 'fake-smart' };
  const calls: FakeCall[] = [];
  const modelFor = (tier: LlmTier): string => models[tier];

  async function generateObject<T>(
    req: GenerateObjectRequest<T>,
  ): Promise<GenerateObjectResult<T>> {
    if (req.signal?.aborted) throw new AppError('ABORTED', 'request aborted');
    const call: FakeCall = {
      tier: req.tier,
      schemaName: req.schemaName,
      model: modelFor(req.tier),
      system: req.system,
      input: req.input,
      data: readData(req.input),
    };
    calls.push(call);
    const fallback = defaultReply(call);
    const reply = opts.respond ? opts.respond(call, fallback) : fallback;
    const parsed = req.schema.safeParse(reply);
    if (!parsed.success) {
      throw new AppError('LLM_INVALID_OUTPUT', 'fake reply does not match the schema', {
        details: { schemaName: req.schemaName },
      });
    }
    return {
      value: parsed.data,
      provider: name,
      model: call.model,
      servedModel: opts.servedModel ?? call.model,
      usage: { inputTokens: req.input.length, outputTokens: JSON.stringify(reply).length },
    };
  }

  return { name, modelFor, generateObject, calls };
}
