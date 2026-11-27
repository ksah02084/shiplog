import { formatInteger, formatShare } from '../../lib/format';
import {
  buildOwnershipBar,
  type OwnershipBarInput,
  summarizeOwnershipBar,
} from '../charts/ownership-bar';
import { slotClass } from '../charts/palette';

/**
 * The ownership bar (UI 2.4): a 100% horizontal bar of the area's lines with 2 px gaps between the
 * segments and a legend that names every segment with its share, so colour carries nothing alone
 * and the layout holds on a phone (the legend wraps). Drawn on the server; the owners table
 * under it is the table alternative.
 */
export function OwnershipBarView({ input }: { input: OwnershipBarInput }) {
  const bar = buildOwnershipBar(input);
  if (bar.segments.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={summarizeOwnershipBar(bar)}
        className="flex h-6 w-full gap-0.5 overflow-hidden rounded-[4px]"
      >
        {bar.segments.map((segment) => (
          <span
            key={segment.key}
            title={`${segment.label}: ${formatInteger(segment.lines)} lines (${formatShare(segment.share)})`}
            // Widths are shares of the bar, so they are the chart's dimensions (CONVENTIONS 10).
            style={{ flexGrow: segment.share }}
            className={
              segment.kind === 'unattributed'
                ? 'min-w-0.5 basis-0 border border-dashed border-fg-subtle'
                : `min-w-0.5 basis-0 ${slotClass(segment.slot)}`
            }
          />
        ))}
      </div>
      <ul aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {bar.segments.map((segment) => (
          <li key={segment.key} className="inline-flex items-center gap-1.5">
            <span
              className={
                segment.kind === 'unattributed'
                  ? 'size-2.5 rounded-[2px] border border-dashed border-fg-subtle'
                  : `size-2.5 rounded-[2px] ${slotClass(segment.slot)}`
              }
            />
            <span className="break-all">{segment.label}</span>
            <span className="tabular">{formatShare(segment.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
