import { COUNTED_CLASSES } from '../classify';
import type { FileClass, RawFileChange } from '../types';

/**
 * Bump when any sweep rule changes (METRICS §2.6). Rules may only read what is stored for a commit
 * (path, numstat, stored subject) plus the HEAD context (`.gitattributes`, generated-marker and
 * binary paths, `.git-blame-ignore-revs`): incremental refresh reclassifies stored facts in place
 * from exactly those inputs (ADR 0013). A rule that needs anything else must force a full scan.
 */
export const SWEEP_VERSION = 1;

export type SweepReason = 'blame_ignore_revs' | 'message' | 'shape';

const MESSAGE_MIN_FILES = 20;
const SHAPE_MIN_FILES = 50;
const SHAPE_MIN_LINES = 2000;
/** Balanced share of files, as a fraction numerator/denominator (80%) to keep integer math. */
const SHAPE_BALANCED_SHARE = [4, 5] as const;

const SWEEP_MESSAGE_RE =
  /\b(format(ting|ted)?|re-?format|prettier|black|gofmt|rustfmt|clang-format|isort|ruff format|lint[- ]?fix|eslint --fix|autofix|codemod|license headers?|copyright headers?|whitespace|trailing spaces|line endings|crlf)\b/i;

export interface SweepCommit {
  subject: string;
  files: readonly RawFileChange[];
  sha: string;
}

export interface SweepContext {
  ignoreRevs: ReadonlySet<string>;
  classOf: (path: string) => FileClass;
}

export interface SweepResult {
  isSweep: boolean;
  reason: SweepReason | null;
}

/** A file whose additions and deletions are within max(2, 10%) of each other. */
function isBalanced(file: RawFileChange): boolean {
  const added = file.additions ?? 0;
  const deleted = file.deletions ?? 0;
  if (added === 0 || deleted === 0) return false;
  return Math.abs(added - deleted) <= Math.max(2, 0.1 * Math.max(added, deleted));
}

function isShapeSweep(counted: readonly RawFileChange[]): boolean {
  if (counted.length < SHAPE_MIN_FILES) return false;
  const lines = counted.reduce((sum, f) => sum + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  if (lines < SHAPE_MIN_LINES) return false;
  const balanced = counted.filter(isBalanced).length;
  const [num, den] = SHAPE_BALANCED_SHARE;
  return balanced * den >= counted.length * num;
}

/** Flags mass mechanical commits (METRICS §2.6 rules S1-S3, checked in that order). */
export function detectSweep(commit: SweepCommit, ctx: SweepContext): SweepResult {
  if (ctx.ignoreRevs.has(commit.sha)) return { isSweep: true, reason: 'blame_ignore_revs' };

  const counted = commit.files.filter((f) => COUNTED_CLASSES.has(ctx.classOf(f.path)));
  if (counted.length >= MESSAGE_MIN_FILES && SWEEP_MESSAGE_RE.test(commit.subject)) {
    return { isSweep: true, reason: 'message' };
  }
  if (isShapeSweep(counted)) return { isSweep: true, reason: 'shape' };
  return { isSweep: false, reason: null };
}
