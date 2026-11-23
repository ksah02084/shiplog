import { parseConventional } from '../history';
import type { PrKind } from '../types';

export type KindSource = 'conventional_title' | 'label' | 'none';

// METRICS §4.2 rule 1.
const CONVENTIONAL_KINDS: Readonly<Record<string, PrKind>> = {
  feat: 'feat',
  fix: 'fix',
  refactor: 'refactor',
  perf: 'perf',
  test: 'test',
  tests: 'test',
  docs: 'docs',
  chore: 'chore',
  build: 'chore',
  ci: 'chore',
  style: 'chore',
  revert: 'chore',
};

// METRICS §4.2 rule 2; the order is the precedence when a PR carries labels of several kinds.
const LABEL_KINDS: readonly (readonly [PrKind, ReadonlySet<string>])[] = [
  ['fix', new Set(['bug', 'bugfix', 'fix', 'regression', 'hotfix'])],
  ['feat', new Set(['feature', 'enhancement', 'feat', 'new feature'])],
  ['perf', new Set(['performance', 'perf', 'optimization'])],
  ['refactor', new Set(['refactor', 'refactoring', 'cleanup', 'tech debt', 'tech-debt'])],
  ['docs', new Set(['documentation', 'docs'])],
  ['test', new Set(['test', 'tests', 'testing'])],
  [
    'chore',
    new Set([
      'chore',
      'dependencies',
      'deps',
      'ci',
      'build',
      'maintenance',
      'release',
      'infrastructure',
    ]),
  ],
];

const LABEL_PREFIX_RE = /^(?:type|kind)[:/]\s*/;

/** Lowercases a label and strips a `type:`, `type/`, `kind:` or `kind/` prefix (METRICS §4.2). */
export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(LABEL_PREFIX_RE, '');
}

/** The kind a label stands for, or null when it is not a kind label. */
export function kindOfLabel(label: string): PrKind | null {
  const normalized = normalizeLabel(label);
  return LABEL_KINDS.find(([, labels]) => labels.has(normalized))?.[0] ?? null;
}

/**
 * The kind of a PR and where it came from (METRICS §4.2): a Conventional Commit title wins, then
 * labels (in kind precedence order), else `other` with source `none`. The LLM fallback is applied
 * later by the summarizing stage and only to PRs left at `none`.
 */
export function classifyPrKind(pr: { title: string; labels: readonly string[] }): {
  kind: PrKind;
  source: KindSource;
} {
  const conventional = parseConventional(pr.title);
  const fromTitle = conventional ? CONVENTIONAL_KINDS[conventional.type] : undefined;
  if (fromTitle) return { kind: fromTitle, source: 'conventional_title' };
  const normalized = new Set(pr.labels.map(normalizeLabel));
  for (const [kind, labels] of LABEL_KINDS) {
    if ([...normalized].some((label) => labels.has(label))) return { kind, source: 'label' };
  }
  return { kind: 'other', source: 'none' };
}
