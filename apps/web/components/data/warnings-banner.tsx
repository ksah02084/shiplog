import { Info } from 'lucide-react';

export interface BannerWarning {
  code: string;
  /** User-facing copy (`warningCopy`), not the stored developer message. */
  message: string;
}

/**
 * Collapsible list of run warnings (UI 3, `partial` runs). Collapsed by default so a long list
 * does not push content down; the summary always states how many notes there are.
 */
export function WarningsBanner({ warnings }: { warnings: readonly BannerWarning[] }) {
  if (warnings.length === 0) return null;
  const noun = warnings.length === 1 ? 'note' : 'notes';
  return (
    <details className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
      <summary className="flex cursor-pointer items-center gap-2 font-medium">
        <Info className="size-4 text-fg-muted" aria-hidden="true" />
        {warnings.length} {noun} about this analysis
      </summary>
      <ul className="mt-3 flex list-disc flex-col gap-1 pl-10 text-fg-muted">
        {warnings.map((warning) => (
          <li key={warning.code}>{warning.message}</li>
        ))}
      </ul>
    </details>
  );
}
