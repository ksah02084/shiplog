import { pgEnum } from 'drizzle-orm/pg-core';

export const runStatus = pgEnum('run_status', [
  'queued',
  'running',
  'ready',
  'partial',
  'failed',
  'superseded',
]);

export const runStage = pgEnum('run_stage', [
  'cloning',
  'scanning_history',
  'resolving_identities',
  'fetching_github',
  'aggregating',
  'analyzing_ownership',
  'summarizing',
]);

export const runKind = pgEnum('run_kind', ['full', 'incremental']);

export const fileClass = pgEnum('file_class', [
  'source',
  'test',
  'docs',
  'config',
  'generated',
  'vendored',
  'lockfile',
  'binary',
]);

export const personKind = pgEnum('person_kind', ['user', 'bot', 'unlinked']);

export const aliasSource = pgEnum('alias_source', [
  'noreply',
  'noreply_legacy',
  'mailmap',
  'api',
  'email_cache',
  'unresolved',
]);

export const creditRole = pgEnum('credit_role', ['author', 'coauthor']);

export const prState = pgEnum('pr_state', ['open', 'closed', 'merged']);

export const reviewState = pgEnum('review_state', [
  'approved',
  'changes_requested',
  'commented',
  'dismissed',
]);

export const prKind = pgEnum('pr_kind', [
  'feat',
  'fix',
  'refactor',
  'perf',
  'test',
  'docs',
  'chore',
  'other',
]);

export const kindSource = pgEnum('kind_source', ['conventional_title', 'label', 'llm', 'none']);

export const llmStatus = pgEnum('llm_status', ['ok', 'invalid', 'refused', 'error']);

export const blameStatus = pgEnum('blame_status', ['ok', 'timeout', 'skipped', 'error']);

export const moduleKind = pgEnum('module_kind', ['root', 'manifest', 'top_level']);

export const areaRisk = pgEnum('area_risk', ['none', 'single_owner', 'orphaned']);
