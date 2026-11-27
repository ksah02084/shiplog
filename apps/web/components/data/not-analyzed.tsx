import { Page } from '../layout/page';
import { AnalyzeForm } from './analyze-form';

/** Unknown repository (UI 3): offer to analyze it; visiting never calls GitHub. */
export function NotAnalyzed({ owner, name }: { owner: string; name: string }) {
  return (
    <Page className="items-start">
      <h1 className="text-2xl font-semibold tracking-tight">
        <span className="font-mono text-[0.9em]">
          {owner}/{name}
        </span>{' '}
        has not been analyzed yet
      </h1>
      <p className="max-w-xl text-fg-muted">
        Analysis reads the repository&apos;s public history and usually takes a few minutes.
      </p>
      <AnalyzeForm repo={`${owner}/${name}`} submitLabel="Analyze" />
    </Page>
  );
}
