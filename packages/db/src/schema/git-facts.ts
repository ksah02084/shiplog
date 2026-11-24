import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { bigintNumber, shaCheck, timestamptz } from './columns';
import { blameStatus, creditRole, fileClass } from './enums';
import { repos } from './repos';

const repoIdColumn = () =>
  bigintNumber()
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' });

export const commits = pgTable(
  'commits',
  {
    repoId: repoIdColumn(),
    sha: text().notNull(),
    // Raw git author, before mailmap.
    authorEmailHmac: text().notNull(),
    authorName: text().notNull(),
    // Never credited.
    committerEmailHmac: text().notNull(),
    // Metrics use `authoredAt`.
    authoredAt: timestamptz().notNull(),
    committedAt: timestamptz().notNull(),
    // First line, truncated to 300 chars.
    subject: text().notNull(),
    convType: text(),
    convScope: text(),
    isFirstParent: boolean().notNull(),
    // All classes, before exclusions.
    filesChanged: integer().notNull(),
    additionsRaw: integer().notNull(),
    deletionsRaw: integer().notNull(),
    isSweep: boolean().notNull(),
    // `blame_ignore_revs` | `message` | `shape`
    sweepReason: text(),
    revertsSha: text(),
    prNumber: integer(),
    ingestedRunId: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.sha] }),
    index('commits_repo_id_authored_at_idx').on(t.repoId, t.authoredAt),
    index('commits_repo_id_pr_number_idx').on(t.repoId, t.prNumber),
    index('commits_repo_id_reverts_sha_idx')
      .on(t.repoId, t.revertsSha)
      .where(sql`${t.revertsSha} is not null`),
    shaCheck('commits_sha_check', t.sha),
    shaCheck('commits_reverts_sha_check', t.revertsSha),
  ],
);

export const commitAuthors = pgTable(
  'commit_authors',
  {
    repoId: bigintNumber().notNull(),
    sha: text().notNull(),
    emailHmac: text().notNull(),
    role: creditRole().notNull(),
    name: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.sha, t.emailHmac] }),
    foreignKey({
      name: 'commit_authors_commit_fk',
      columns: [t.repoId, t.sha],
      foreignColumns: [commits.repoId, commits.sha],
    }).onDelete('cascade'),
    index('commit_authors_repo_id_email_hmac_idx').on(t.repoId, t.emailHmac),
  ],
);

export const fileChanges = pgTable(
  'file_changes',
  {
    repoId: bigintNumber().notNull(),
    sha: text().notNull(),
    // Path after the change.
    path: text().notNull(),
    // Rename/copy source.
    oldPath: text(),
    // Null for binary files.
    additions: integer(),
    deletions: integer(),
    fileClass: fileClass().notNull(),
    isOutlier: boolean().notNull(),
    classifierVersion: smallint().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.sha, t.path] }),
    foreignKey({
      name: 'file_changes_commit_fk',
      columns: [t.repoId, t.sha],
      foreignColumns: [commits.repoId, commits.sha],
    }).onDelete('cascade'),
  ],
);

export const blobStats = pgTable(
  'blob_stats',
  {
    repoId: repoIdColumn(),
    blobSha: text().notNull(),
    // Null for blobs too big to count (streamed, not read whole).
    lineCount: integer(),
    byteSize: integer().notNull(),
    isBinary: boolean().notNull(),
    hasGeneratedMarker: boolean().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.blobSha] }),
    shaCheck('blob_stats_blob_sha_check', t.blobSha),
  ],
);

export const blameFiles = pgTable(
  'blame_files',
  {
    repoId: repoIdColumn(),
    path: text().notNull(),
    blobSha: text().notNull(),
    // Hash of (blame flags, sweep set version, ignore-revs file hash).
    blameVersion: text().notNull(),
    status: blameStatus().notNull(),
    totalLines: integer().notNull(),
    durationMs: integer().notNull(),
    computedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.path, t.blobSha, t.blameVersion] }),
    shaCheck('blame_files_blob_sha_check', t.blobSha),
  ],
);

export const blameSegments = pgTable(
  'blame_segments',
  {
    repoId: bigintNumber().notNull(),
    path: text().notNull(),
    blobSha: text().notNull(),
    blameVersion: text().notNull(),
    commitSha: text().notNull(),
    lineCount: integer().notNull(),
  },
  (t) => [
    primaryKey({
      name: 'blame_segments_pk',
      columns: [t.repoId, t.path, t.blobSha, t.blameVersion, t.commitSha],
    }),
    foreignKey({
      name: 'blame_segments_blame_file_fk',
      columns: [t.repoId, t.path, t.blobSha, t.blameVersion],
      foreignColumns: [
        blameFiles.repoId,
        blameFiles.path,
        blameFiles.blobSha,
        blameFiles.blameVersion,
      ],
    }).onDelete('cascade'),
    // Force-push cleanup.
    index('blame_segments_repo_id_commit_sha_idx').on(t.repoId, t.commitSha),
    shaCheck('blame_segments_commit_sha_check', t.commitSha),
  ],
);
