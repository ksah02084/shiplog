import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import type { RepoPageDecision } from '../../lib/repo-page';
import { Page } from '../layout/page';
import { AnalyzeForm } from './analyze-form';
import { NotAnalyzed } from './not-analyzed';
import { ReplacedNotice } from './replaced-notice';

/**
 * What a repository page shows when its repository has no live data to read (UI 3 "Common
 * behavior"): the not-analyzed page, the replaced-run notice or the failure with a retry; a
 * redirect decision redirects. Returns null for a live repository, so the page renders itself.
 */
export function repoUnavailableView(
  decision: RepoPageDecision,
  target: { owner: string; name: string },
): ReactNode | null {
  switch (decision.kind) {
    case 'not_analyzed':
      return <NotAnalyzed owner={target.owner} name={target.name} />;
    case 'redirect':
      return redirect(decision.to);
    case 'replaced':
      return (
        <Page>
          <ReplacedNotice owner={decision.owner} name={decision.name} />
        </Page>
      );
    case 'failed':
      return (
        <Page className="items-start">
          <h1 className="text-2xl font-semibold tracking-tight">
            <span className="font-mono text-[0.9em]">
              {decision.owner}/{decision.name}
            </span>
          </h1>
          <p role="alert" className="max-w-xl">
            The last analysis failed. {decision.message}
          </p>
          <AnalyzeForm repo={`${decision.owner}/${decision.name}`} submitLabel="Try again" />
        </Page>
      );
    case 'live':
      return null;
  }
}
