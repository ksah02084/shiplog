import type { RunWarning } from '@shiplog/core';
import { eq } from 'drizzle-orm';
import type { Db } from '../client';
import type { RunStageName, StageStatus } from '../schema';
import { runs } from '../schema';

/** What the "Data as of" line and the run details drawer show about a completed run. */
export interface RunInfo {
  id: string;
  repoId: number | null;
  kind: 'full' | 'incremental';
  status: 'ready' | 'partial';
  /** Completion time; anchors relative ranges and the "Data as of" date. */
  finishedAt: Date;
  /** Start of the GitHub sync: base facts written after it belong to a newer run. */
  githubSyncedAt: Date | null;
  headSha: string | null;
  ownershipMethod: 'full' | 'sampled' | null;
  /** Share of counted lines that were blamed, in [0, 1]. */
  ownershipCoverage: number | null;
  /** Null when summaries were disabled for the run. */
  llm: { provider: string; fastModel: string | null; smartModel: string | null } | null;
  stages: { id: RunStageName; status: StageStatus; durationMs: number | null }[];
  warnings: RunWarning[];
}

const STAGE_ORDER: readonly RunStageName[] = [
  'cloning',
  'scanning_history',
  'resolving_identities',
  'fetching_github',
  'aggregating',
  'analyzing_ownership',
  'summarizing',
];

/** A run that finished, or null for an unknown id or one that has not completed. */
export async function getRunInfo(db: Db, runId: string): Promise<RunInfo | null> {
  const [row] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!row?.finishedAt || (row.status !== 'ready' && row.status !== 'partial')) return null;
  return {
    id: row.id,
    repoId: row.repoId,
    kind: row.kind,
    status: row.status,
    finishedAt: row.finishedAt,
    githubSyncedAt: row.githubSyncedAt,
    headSha: row.headSha,
    ownershipMethod:
      row.ownershipMethod === 'full' || row.ownershipMethod === 'sampled'
        ? row.ownershipMethod
        : null,
    ownershipCoverage: row.ownershipCoverage,
    llm: row.llmProvider
      ? { provider: row.llmProvider, fastModel: row.llmFastModel, smartModel: row.llmSmartModel }
      : null,
    stages: STAGE_ORDER.map((id) => {
      const state = row.stages[id];
      const startedAt = state?.startedAt ? Date.parse(state.startedAt) : Number.NaN;
      const finishedAt = state?.finishedAt ? Date.parse(state.finishedAt) : Number.NaN;
      return {
        id,
        status: state?.status ?? 'pending',
        durationMs:
          Number.isFinite(startedAt) && Number.isFinite(finishedAt)
            ? Math.max(0, finishedAt - startedAt)
            : null,
      };
    }),
    warnings: row.warnings,
  };
}
