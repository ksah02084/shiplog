import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { ProgressView } from '../../../../../components/data/progress-view';
import { Page } from '../../../../../components/layout/page';
import { getLatestRunFor, getRunStatus } from '../../../../../lib/data';
import { toRunStatusResponse } from '../../../../../lib/run-status';
import { analyzingPath, repoPath } from '../../../../../lib/urls';
import { parseRepoParams, parseRunId, type SearchParams } from '../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo } = await params;
  const target = parseRepoParams(owner, repo);
  return {
    title: target ? `Analyzing ${target.owner}/${target.name}` : 'Not found',
    robots: { index: false },
  };
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export default async function AnalyzingPage({ params, searchParams }: PageProps) {
  const { owner: rawOwner, repo: rawRepo } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target) notFound();

  const search = await searchParams;
  const requested = search.run === undefined ? null : parseRunId(search.run);
  if (search.run !== undefined && requested === null) notFound();

  // Without `?run=` the newest run for this name is shown; with none, offer to analyze.
  const status = requested
    ? await getRunStatus(requested)
    : await getLatestRunFor(target.owner, target.name);
  if (!status) {
    if (requested) notFound();
    redirect(repoPath(target.owner, target.name));
  }

  // A run id from another repository's page is shown under its own address.
  const matches =
    (sameName(status.requestedOwner, target.owner) &&
      sameName(status.requestedName, target.name)) ||
    (status.repo !== null &&
      sameName(status.repo.owner, target.owner) &&
      sameName(status.repo.name, target.name));
  if (!matches) redirect(analyzingPath(status.requestedOwner, status.requestedName, status.id));

  const initial = toRunStatusResponse(status);
  if (initial.redirectTo) redirect(initial.redirectTo);

  return (
    <Page>
      <ProgressView key={initial.id} owner={target.owner} name={target.name} initial={initial} />
    </Page>
  );
}
