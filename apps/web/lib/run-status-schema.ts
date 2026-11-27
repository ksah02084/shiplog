import * as z from 'zod/mini';

// The JSON contract of `GET /api/runs/:id` (UI 4.2). Client-safe: it depends only on `zod/mini`, the
// small build of zod, so the progress page validates what it polls with the same schema the route
// handler uses.

/** The pipeline stages in execution order (ARCHITECTURE 4.2) with their user-facing labels. */
export const STAGES = [
  { id: 'cloning', label: 'Fetching the repository' },
  { id: 'scanning_history', label: 'Reading commit history' },
  { id: 'resolving_identities', label: 'Matching contributors to accounts' },
  { id: 'fetching_github', label: 'Loading pull requests and reviews' },
  { id: 'aggregating', label: 'Computing metrics' },
  { id: 'analyzing_ownership', label: 'Analyzing code ownership' },
  { id: 'summarizing', label: 'Writing summaries' },
] as const;

export type StageId = (typeof STAGES)[number]['id'];

const StageIdSchema = z.enum(STAGES.map((stage) => stage.id) as [StageId, ...StageId[]]);

export const StageStatusSchema = z.enum([
  'pending',
  'running',
  'done',
  'skipped',
  'degraded',
  'failed',
]);

export type StageStatus = z.infer<typeof StageStatusSchema>;

export const RunStatusResponseSchema = z.object({
  id: z.string(),
  status: z.enum(['queued', 'running', 'ready', 'partial', 'failed', 'superseded']),
  stage: z.nullable(StageIdSchema),
  stages: z.array(
    z.object({
      id: StageIdSchema,
      status: StageStatusSchema,
      durationMs: z.nullable(z.number()),
    }),
  ),
  progress: z.nullable(
    z.object({ done: z.number(), total: z.nullable(z.number()), label: z.string() }),
  ),
  waitingUntil: z.nullable(z.string()),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  error: z.nullable(z.object({ code: z.string(), message: z.string() })),
  redirectTo: z.nullable(z.string()),
});

export type RunStatusResponse = z.infer<typeof RunStatusResponseSchema>;

/** Statuses after which nothing more will change on the progress page. */
export function isTerminal(status: RunStatusResponse['status']): boolean {
  return (
    status === 'ready' || status === 'partial' || status === 'failed' || status === 'superseded'
  );
}
