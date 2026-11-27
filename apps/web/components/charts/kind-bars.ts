/** One bar of the PR kinds chart (UI 2.4): a kind, its count and the bar's width. */
export interface KindBar {
  kind: string;
  count: number;
  /** Width of the bar relative to the largest count, in whole percent (the largest is 100). */
  percent: number;
}

/**
 * Horizontal bars for a breakdown of PRs by kind: one bar per kind with at least one PR, widest
 * first, widths relative to the largest so the shapes compare at a glance. Pure; the labels and
 * counts are text next to each bar, so the bars themselves carry no information alone.
 */
export function buildKindBars(kinds: readonly { kind: string; count: number }[]): KindBar[] {
  const present = kinds.filter((entry) => entry.count > 0);
  const max = Math.max(0, ...present.map((entry) => entry.count));
  return present
    .map((entry) => ({
      kind: entry.kind,
      count: entry.count,
      percent: max === 0 ? 0 : Math.max(2, Math.round((entry.count / max) * 100)),
    }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/**
 * The `limit` biggest kinds and everything else added up as `other` (joined with a kind that is
 * itself `other`), so a card with eight kinds shows a short, balanced chart. Counts still add up
 * to the total; nothing is dropped. With `limit` kinds or fewer it returns them unchanged.
 */
export function topKinds(
  kinds: readonly { kind: string; count: number }[],
  limit: number,
): { kind: string; count: number }[] {
  const present = buildKindBars(kinds).map(({ kind, count }) => ({ kind, count }));
  const named = present.filter((entry) => entry.kind !== 'other');
  const otherCount = present.find((entry) => entry.kind === 'other')?.count ?? 0;
  if (named.length + (otherCount > 0 ? 1 : 0) <= limit) return present;
  const shown = named.slice(0, limit);
  const rest = named.slice(limit).reduce((total, entry) => total + entry.count, 0) + otherCount;
  return [...shown, { kind: 'other', count: rest }];
}

/** A short text summary of the bars, for the accessible name. */
export function summarizeKinds(bars: readonly KindBar[]): string {
  if (bars.length === 0) return 'No merged PRs.';
  const total = bars.reduce((sum, bar) => sum + bar.count, 0);
  const parts = bars.map((bar) => `${bar.count} ${bar.kind}`).join(', ');
  return `${total} merged ${total === 1 ? 'PR' : 'PRs'} by kind: ${parts}.`;
}
