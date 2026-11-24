import type { RunWarning } from '@shiplog/core';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bigintNumber, shaCheck, timestamptz } from './columns';
import { runKind, runStage, runStatus } from './enums';

export type RunStageName = (typeof runStage.enumValues)[number];

export type StageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'degraded' | 'failed';

export interface StageState {
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  attempts: number;
}

export interface RunProgress {
  done: number;
  total: number | null;
  label: string;
}

export const repos = pgTable(
  'repos',
  {
    id: bigintNumber().primaryKey(),
    nodeId: text().notNull(),
    owner: text().notNull(),
    name: text().notNull(),
    ownerLower: text().generatedAlwaysAs(sql`lower(owner)`),
    nameLower: text().generatedAlwaysAs(sql`lower(name)`),
    defaultBranch: text().notNull(),
    isPrivate: boolean().notNull(),
    isFork: boolean().notNull(),
    isArchived: boolean().notNull(),
    description: text(),
    sizeKb: integer().notNull(),
    primaryLanguage: text(),
    ghCreatedAt: timestamptz().notNull(),
    ghPushedAt: timestamptz(),
    // The atomic read pointer (ADR 0003).
    currentRunId: uuid().references((): AnyPgColumn => runs.id, { onDelete: 'set null' }),
    lastAnalyzedSha: text(),
    prsCursor: timestamptz(),
    classifierVersion: smallint(),
    sweepVersion: smallint(),
    gitattributesHash: text(),
    mailmapHash: text(),
    blameIgnoreHash: text(),
    // sha256 of the HEAD paths with a generated marker or binary content that classified the
    // stored `file_changes`; a change reclassifies the rows that could be affected.
    classifyPathsHash: text(),
    createdAt: timestamptz().notNull().defaultNow(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('repos_owner_lower_name_lower_uq').on(t.ownerLower, t.nameLower),
    // Repository search of the command menu (UI 6): `owner/name` matched by substring.
    index('repos_full_name_trgm_idx').using(
      'gin',
      sql`(${t.ownerLower} || '/' || ${t.nameLower}) gin_trgm_ops`,
    ),
    shaCheck('repos_last_analyzed_sha_check', t.lastAnalyzedSha),
  ],
);

export const repoNames = pgTable(
  'repo_names',
  {
    ownerLower: text().notNull(),
    nameLower: text().notNull(),
    repoId: bigintNumber()
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    lastSeenAt: timestamptz().notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerLower, t.nameLower] })],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    repoId: bigintNumber().references(() => repos.id, { onDelete: 'cascade' }),
    requestedOwner: text().notNull(),
    requestedName: text().notNull(),
    requestedKey: text().notNull(),
    kind: runKind().notNull(),
    status: runStatus().notNull().default('queued'),
    stage: runStage(),
    stages: jsonb().$type<Partial<Record<RunStageName, StageState>>>().notNull().default({}),
    progress: jsonb().$type<RunProgress>(),
    warnings: jsonb().$type<RunWarning[]>().notNull().default([]),
    errorCode: text(),
    errorMessage: text(),
    baseRunId: uuid(),
    duplicateOfRunId: uuid(),
    headSha: text(),
    fromSha: text(),
    githubSyncedAt: timestamptz(),
    ownershipMethod: text(),
    ownershipCoverage: doublePrecision(),
    llmProvider: text(),
    llmFastModel: text(),
    llmSmartModel: text(),
    waitingUntil: timestamptz(),
    heartbeatAt: timestamptz(),
    createdAt: timestamptz().notNull().defaultNow(),
    startedAt: timestamptz(),
    // Anchors relative date ranges (DATA_MODEL 8).
    finishedAt: timestamptz(),
  },
  (t) => [
    // One active run per requested name.
    uniqueIndex('runs_active_requested_key_uq')
      .on(t.requestedKey)
      .where(sql`${t.status} in ('queued', 'running')`),
    // One active run per repo; a violation during `cloning` marks the run superseded.
    uniqueIndex('runs_active_repo_id_uq')
      .on(t.repoId)
      .where(sql`${t.status} in ('queued', 'running') and ${t.repoId} is not null`),
    index('runs_status_created_at_idx').on(t.status, t.createdAt),
    // `getLatestRunFor`.
    index('runs_requested_key_created_at_idx').on(t.requestedKey, t.createdAt.desc()),
    index('runs_repo_id_created_at_idx').on(t.repoId, t.createdAt.desc().nullsFirst()),
    shaCheck('runs_head_sha_check', t.headSha),
    shaCheck('runs_from_sha_check', t.fromSha),
  ],
);

export const runEvents = pgTable(
  'run_events',
  {
    id: bigintNumber().primaryKey().generatedAlwaysAsIdentity(),
    runId: uuid()
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    at: timestamptz().notNull().defaultNow(),
    level: text().notNull(),
    stage: runStage(),
    code: text().notNull(),
    message: text().notNull(),
    data: jsonb(),
  },
  (t) => [index('run_events_run_id_at_idx').on(t.runId, t.at)],
);
