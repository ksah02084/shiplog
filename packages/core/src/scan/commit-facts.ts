import { type ClassifyContext, classifyPath } from '../classify';
import { parseCoAuthorTrailer, parseConventional, parsePrSuffix } from '../history';
import { sanitizeGitName } from '../identity';
import { detectSweep, isOutlier, type SweepReason } from '../sweep';
import type { FileClass, RawCommit } from '../types';
import { hmacEmail, normalizeEmail } from '../util';

/** `commits.subject` is cut to this many characters (DATA_MODEL §4). */
export const SUBJECT_MAX_CHARS = 300;
const INT4_MAX = 2_147_483_647;

export interface CommitAuthorFacts {
  emailHmac: string;
  role: 'author' | 'coauthor';
  name: string;
}

export interface FileChangeFacts {
  path: string;
  oldPath: string | null;
  additions: number | null;
  deletions: number | null;
  fileClass: FileClass;
  isOutlier: boolean;
}

/** A scanned commit in storage shape. Raw emails are replaced by HMACs (ADR 0011). */
export interface CommitFacts {
  sha: string;
  authorEmailHmac: string;
  authorName: string;
  committerEmailHmac: string;
  authoredAt: Date;
  committedAt: Date;
  subject: string;
  convType: string | null;
  convScope: string | null;
  filesChanged: number;
  additionsRaw: number;
  deletionsRaw: number;
  isSweep: boolean;
  sweepReason: SweepReason | null;
  authors: CommitAuthorFacts[];
  files: FileChangeFacts[];
}

export interface CommitFactsContext {
  hmacKey: string;
  /** HEAD `.gitattributes` and generated-marker paths; `isBinary` is decided per file here. */
  classify: Omit<ClassifyContext, 'isBinary'>;
  /** HEAD paths whose blob contains a NUL byte. */
  binaryPaths: ReadonlySet<string>;
  /** Shas from HEAD `.git-blame-ignore-revs`. */
  ignoreRevs: ReadonlySet<string>;
}

/** Cuts `text` to `max` UTF-16 units without splitting a surrogate pair. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.charCodeAt(max - 1);
  return text.slice(0, cut >= 0xd800 && cut <= 0xdbff ? max - 1 : max);
}

/**
 * Cuts a subject to `SUBJECT_MAX_CHARS`. A trailing `(#N)` names the PR a squash commit landed
 * (METRICS §2.4) and is read from the stored subject later, so it is parsed first and kept: the
 * cut text ends in `… (#N)`.
 */
function truncateSubject(subject: string): string {
  if (subject.length <= SUBJECT_MAX_CHARS) return subject;
  const pr = parsePrSuffix(subject);
  if (pr === null) return truncate(subject, SUBJECT_MAX_CHARS);
  const tail = `… (#${pr})`;
  return truncate(subject, SUBJECT_MAX_CHARS - tail.length) + tail;
}

const clampInt = (value: number): number => Math.min(value, INT4_MAX);

function authorsOf(commit: RawCommit, hmacKey: string): CommitAuthorFacts[] {
  const authorHmac = hmacEmail(hmacKey, commit.authorEmail);
  const authors: CommitAuthorFacts[] = [
    { emailHmac: authorHmac, role: 'author', name: sanitizeGitName(commit.authorName) },
  ];
  const seen = new Set([authorHmac]);
  for (const trailer of commit.coAuthorTrailers) {
    const parsed = parseCoAuthorTrailer(trailer);
    if (!parsed || normalizeEmail(parsed.email) === '') continue;
    const emailHmac = hmacEmail(hmacKey, parsed.email);
    if (seen.has(emailHmac)) continue;
    seen.add(emailHmac);
    authors.push({ emailHmac, role: 'coauthor', name: sanitizeGitName(parsed.name) });
  }
  return authors;
}

/** What a file change is classified from: its path and the numstat that says whether it is binary. */
export interface ClassifiableFile {
  path: string;
  additions: number | null;
  deletions: number | null;
}

/** The classification-relevant HEAD context shared by a scan and a reclassification. */
export type ClassificationContext = Pick<
  CommitFactsContext,
  'classify' | 'binaryPaths' | 'ignoreRevs'
>;

/** Class and outlier flag of one file change (METRICS §2.5, §3.3). */
export function classifyFileChange(
  file: ClassifiableFile,
  ctx: ClassificationContext,
): { fileClass: FileClass; isOutlier: boolean } {
  const fileClass = classifyPath(file.path, {
    ...ctx.classify,
    isBinary: file.additions === null || ctx.binaryPaths.has(file.path),
  });
  return {
    fileClass,
    isOutlier: isOutlier({ fileClass, additions: file.additions, deletions: file.deletions }),
  };
}

function filesOf(commit: RawCommit, ctx: CommitFactsContext): FileChangeFacts[] {
  const byPath = new Map<string, FileChangeFacts>();
  for (const file of commit.files) {
    if (byPath.has(file.path)) continue;
    byPath.set(file.path, {
      path: file.path,
      oldPath: file.oldPath,
      additions: file.additions,
      deletions: file.deletions,
      ...classifyFileChange(file, ctx),
    });
  }
  return [...byPath.values()];
}

/** A stored commit with its file changes, as `reclassifyCommit` needs it. */
export interface StoredCommit {
  sha: string;
  /** The stored subject, already cut to `SUBJECT_MAX_CHARS`. */
  subject: string;
  files: readonly (ClassifiableFile & { oldPath: string | null })[];
}

export interface Reclassified {
  isSweep: boolean;
  sweepReason: SweepReason | null;
  files: { path: string; fileClass: FileClass; isOutlier: boolean }[];
}

/** Sweep verdict of a commit whose files are already classified (METRICS §2.6). */
function sweepOf(
  commit: StoredCommit,
  classes: ReadonlyMap<string, FileClass>,
  ignoreRevs: ReadonlySet<string>,
) {
  return detectSweep(commit, {
    ignoreRevs,
    classOf: (path) => classes.get(path) ?? 'source',
  });
}

/**
 * Recomputes what depends on HEAD (file classes, outlier flags, the sweep verdict) for a commit
 * that is already stored, with exactly the rules `buildCommitFacts` applies at scan time, so a
 * scan under context A followed by `reclassifyCommit` under context B equals a scan under B.
 * Used when `CLASSIFIER_VERSION`, `SWEEP_VERSION`, `.gitattributes`, `.git-blame-ignore-revs` or
 * the HEAD generated/binary paths changed since the facts were written (ARCHITECTURE §6).
 */
export function reclassifyCommit(commit: StoredCommit, ctx: ClassificationContext): Reclassified {
  const files = commit.files.map((file) => ({ path: file.path, ...classifyFileChange(file, ctx) }));
  const sweep = sweepOf(commit, new Map(files.map((f) => [f.path, f.fileClass])), ctx.ignoreRevs);
  return { isSweep: sweep.isSweep, sweepReason: sweep.reason, files };
}

/**
 * Turns a scanned commit into storage facts: classifies each path (METRICS §2.5), flags sweeps
 * (§2.6) and outliers (§3.3), parses the Conventional Commit subject, and replaces every email
 * by its HMAC. Pure: all HEAD-derived inputs arrive through `ctx`.
 */
export function buildCommitFacts(commit: RawCommit, ctx: CommitFactsContext): CommitFacts {
  const files = filesOf(commit, ctx);
  const subject = truncateSubject(commit.subject);
  // The sweep verdict reads the stored form (cut subject, one change per path), which is all a
  // later reclassification has, so a scan and a reclassification always agree.
  const sweep = sweepOf(
    { sha: commit.sha, subject, files },
    new Map(files.map((file) => [file.path, file.fileClass])),
    ctx.ignoreRevs,
  );
  const conventional = parseConventional(subject);
  return {
    sha: commit.sha,
    authorEmailHmac: hmacEmail(ctx.hmacKey, commit.authorEmail),
    authorName: sanitizeGitName(commit.authorName),
    committerEmailHmac: hmacEmail(ctx.hmacKey, commit.committerEmail),
    authoredAt: commit.authoredAt,
    committedAt: commit.committedAt,
    subject,
    convType: conventional?.type ?? null,
    convScope: conventional?.scope ?? null,
    filesChanged: files.length,
    additionsRaw: clampInt(files.reduce((sum, file) => sum + (file.additions ?? 0), 0)),
    deletionsRaw: clampInt(files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)),
    isSweep: sweep.isSweep,
    sweepReason: sweep.reason,
    authors: authorsOf(commit, ctx.hmacKey),
    files,
  };
}
