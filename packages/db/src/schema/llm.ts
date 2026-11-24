import { integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { bigintNumber, timestamptz } from './columns';
import { llmStatus } from './enums';
import { repos } from './repos';

const repoIdColumn = () =>
  bigintNumber()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' });

/** Per-PR summaries, read by the web app. `output` is `{ one_line, kind, areas[] }`. */
export const prSummaries = pgTable(
  'pr_summaries',
  {
    id: bigintNumber().primaryKey().generatedAlwaysAsIdentity(),
    repoId: repoIdColumn(),
    prNumber: integer().notNull(),
    // e.g. `pr-summary@1`
    promptVersion: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    // The model that answered, when it differs from `model` (a server-side fallback).
    servedModel: text(),
    inputHash: text().notNull(),
    status: llmStatus().notNull(),
    output: jsonb(),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    createdAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('pr_summaries_repo_pr_prompt_model_uq').on(
      t.repoId,
      t.prNumber,
      t.promptVersion,
      t.model,
    ),
  ],
);

/** Worker-only cache of narratives and cluster names. */
export const llmCache = pgTable('llm_cache', {
  // sha256(purpose|prompt_version|model|input_hash)
  cacheKey: text().primaryKey(),
  // `person_narrative` | `cluster_name`
  purpose: text().notNull(),
  repoId: repoIdColumn(),
  // `person:<id>` | `cluster:<key>`
  subject: text().notNull(),
  promptVersion: text().notNull(),
  provider: text().notNull(),
  model: text().notNull(),
  servedModel: text(),
  inputHash: text().notNull(),
  status: llmStatus().notNull(),
  output: jsonb(),
  inputTokens: integer().notNull().default(0),
  outputTokens: integer().notNull().default(0),
  createdAt: timestamptz().notNull().defaultNow(),
});
