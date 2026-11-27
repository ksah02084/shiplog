import { buildKindBars, summarizeKinds } from '../charts/kind-bars';

/**
 * PRs by kind as horizontal bars (UI 2.4): a neutral fill and the kind and count written next to
 * each bar, so the text is the table alternative and colour carries nothing. Drawn on the server.
 */
export function KindBars({ kinds }: { kinds: readonly { kind: string; count: number }[] }) {
  const bars = buildKindBars(kinds);
  if (bars.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="sr-only">{summarizeKinds(bars)}</p>
      <ul className="flex flex-col gap-1" aria-label="Merged PRs by kind">
        {bars.map((bar) => (
          <li
            key={bar.kind}
            className="grid grid-cols-[4.5rem_1fr_2rem] items-center gap-2 text-xs"
          >
            <span className="text-fg-muted">{bar.kind}</span>
            <span
              aria-hidden="true"
              className="h-2 rounded-r-[4px] bg-fg-subtle print:h-1.5"
              style={{ width: `${bar.percent}%` }}
            />
            <span className="text-right tabular">{bar.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
