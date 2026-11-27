import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { RepoBanners } from '../../../../../../components/dashboard/repo-banners';
import { repoUnavailableView } from '../../../../../../components/data/repo-unavailable';
import { Page } from '../../../../../../components/layout/page';
import { PrCommits } from '../../../../../../components/pr/pr-commits';
import { PrFiles } from '../../../../../../components/pr/pr-files';
import { PrHeader } from '../../../../../../components/pr/pr-header';
import { PrIssues } from '../../../../../../components/pr/pr-issues';
import { PrReviews } from '../../../../../../components/pr/pr-reviews';
import { getLatestRunFor, getPullRequestDetail, getRepoByName } from '../../../../../../lib/data';
import { repoPageTitle } from '../../../../../../lib/page-title';
import { decideRepoPage } from '../../../../../../lib/repo-page';
import { parseRepoParams } from '../../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string; number: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo, number } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) return { title: 'Not found' };
  return {
    title: await repoPageTitle(
      target,
      (repoName) => `PR #${number} · ${repoName}`,
      `PR #${number} · private repository`,
    ),
  };
}

/**
 * A pull request of the live run (UI 4.7). Server component: it resolves the address (unknown
 * repository, active, failed or replaced run, rename; the layout already answered 404 for a number
 * the run does not contain) and renders every section from one DTO. There is no client JavaScript
 * beyond the drawers, and the PR body is never rendered.
 */
export default async function PullRequestPage({ params }: PageProps) {
  const { owner: rawOwner, repo: rawRepo, number: rawNumber } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target || !/^[0-9]{1,9}$/.test(rawNumber)) notFound();

  const [repo, latest] = await Promise.all([
    getRepoByName(target.owner, target.name),
    getLatestRunFor(target.owner, target.name),
  ]);
  const decision = decideRepoPage({ target, repo, latest });
  const unavailable = repoUnavailableView(decision, target);
  if (unavailable) return unavailable;
  if (decision.kind !== 'live') notFound();

  const pr = await getPullRequestDetail({ runId: decision.runId, number: Number(rawNumber) });
  if (!pr) notFound();

  const { owner, name } = decision.repo;
  return (
    <Page>
      <PrHeader repo={decision.repo} pr={pr} />
      <RepoBanners run={pr.run} notice={decision.notice} />
      <PrFiles owner={owner} name={name} files={pr.files} linesEffective={pr.linesEffective} />
      <PrReviews owner={owner} name={name} reviews={pr.reviews} />
      <PrIssues owner={owner} name={name} issues={pr.issues} />
      <PrCommits owner={owner} name={name} commits={pr.commits} />
    </Page>
  );
}
