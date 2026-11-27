import { DASHBOARD_PEOPLE_LIMIT } from '@shiplog/db/read';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ActivitySection } from '../../../../components/dashboard/activity-section';
import { BotsTable } from '../../../../components/dashboard/bots-table';
import { Clusters } from '../../../../components/dashboard/clusters';
import { DashboardHeader } from '../../../../components/dashboard/dashboard-header';
import { FactsRow } from '../../../../components/dashboard/facts-row';
import { ModulesSection } from '../../../../components/dashboard/modules-section';
import { DASHBOARD_COLUMNS } from '../../../../components/dashboard/people-columns';
import { PeopleTable } from '../../../../components/dashboard/people-table';
import { RecentPrs } from '../../../../components/dashboard/recent-prs';
import { RepoBanners } from '../../../../components/dashboard/repo-banners';
import { AnalyzeForm } from '../../../../components/data/analyze-form';
import { HowComputed } from '../../../../components/data/how-computed';
import { NotAnalyzed } from '../../../../components/data/not-analyzed';
import { ReplacedNotice } from '../../../../components/data/replaced-notice';
import { Page } from '../../../../components/layout/page';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../components/ui/card';
import { getWebConfig } from '../../../../lib/config';
import { refreshState } from '../../../../lib/dashboard-view';
import { getLatestRunFor, getRepoByName, getRepoDashboard } from '../../../../lib/data';
import { formatInteger } from '../../../../lib/format';
import { pageMetadata } from '../../../../lib/page-metadata';
import { decideRepoPage } from '../../../../lib/repo-page';
import { peoplePath, repoPath } from '../../../../lib/urls';
import {
  DASHBOARD_SORTS,
  parseListView,
  parseRepoParams,
  type SearchParams,
  sortParam,
} from '../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) return { title: 'Not found' };
  const known = await getRepoByName(target.owner, target.name);
  if (!known?.liveRunId) return { title: `${target.owner}/${target.name}` };
  // A private repository's tags say nothing about it; the layout adds `noindex`.
  if (known.isPrivate) return { title: 'Private repository' };
  const title = `${known.owner}/${known.name}`;
  return pageMetadata({
    title,
    description:
      known.description ?? `Who built what in ${title}, from its git and pull request history.`,
    path: repoPath(known.owner, known.name),
  });
}

/**
 * Repository dashboard (UI 4.3). Server component: it resolves the address (unknown repository,
 * active run, failed run, replaced run, rename), canonicalizes the view parameters, reads the live
 * run once and passes that one DTO to every section, so the page is consistent even if a refresh
 * flips the live run mid-render. Only the chart wrappers, the range picker and the drawers are
 * client components.
 */
export default async function RepoPage({ params, searchParams }: PageProps) {
  const { owner: rawOwner, repo: rawRepo } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target) notFound();

  const search = await searchParams;
  const parsed = parseListView(search, DASHBOARD_SORTS);
  if (parsed.requestedQuery !== parsed.canonicalQuery) {
    redirect(
      `/r/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}${parsed.canonicalQuery}`,
    );
  }
  const { view } = parsed;

  const [repo, latest] = await Promise.all([
    getRepoByName(target.owner, target.name),
    getLatestRunFor(target.owner, target.name),
  ]);
  const decision = decideRepoPage({ target, repo, latest });

  if (decision.kind === 'not_analyzed') {
    return <NotAnalyzed owner={target.owner} name={target.name} />;
  }
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'replaced') {
    return (
      <Page>
        <ReplacedNotice owner={decision.owner} name={decision.name} />
      </Page>
    );
  }
  if (decision.kind === 'failed') {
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
  }

  const dashboard = await getRepoDashboard({
    runId: decision.runId,
    range: view.range,
    metric: view.metric,
    sort: view.sort ?? undefined,
    dir: view.dir ?? undefined,
  });
  if (!dashboard) notFound();

  const { owner, name } = decision.repo;
  const range = dashboard.range?.param ?? 'all';
  const kept = { metric: view.metric, sort: view.sort ?? undefined, dir: view.dir ?? undefined };
  const { sort } = dashboard;
  const peopleHref = peoplePath(owner, name, { range });

  return (
    <Page>
      <DashboardHeader
        repo={decision.repo}
        run={dashboard.run}
        path={repoPath(owner, name)}
        range={range}
        kept={kept}
        refresh={refreshState({
          finishedAt: dashboard.run.finishedAt,
          now: new Date(),
          cooldownMinutes: getWebConfig().refreshCooldownMinutes,
          hasActiveRun: decision.notice?.kind === 'active',
        })}
      />
      <RepoBanners run={dashboard.run} notice={decision.notice} />
      <FactsRow dashboard={dashboard} />
      <ActivitySection
        owner={owner}
        name={name}
        dashboard={dashboard}
        sort={view.sort ?? undefined}
        dir={view.dir ?? undefined}
      />
      <section id="people" aria-labelledby="people-heading">
        <Card>
          <CardHeader>
            <CardTitle id="people-heading">People</CardTitle>
            <div className="flex items-center gap-2">
              <Link href={peopleHref}>All people ({formatInteger(dashboard.people.total)})</Link>
              <HowComputed metricId="contributors" />
            </div>
          </CardHeader>
          <CardContent>
            <PeopleTable
              owner={owner}
              name={name}
              rows={dashboard.people.rows}
              slots={dashboard.slots}
              range={range}
              columns={DASHBOARD_COLUMNS}
              sort={sort}
              sortHref={(key, dir) =>
                `${repoPath(owner, name, { range, metric: view.metric, sort: sortParam(key), dir })}#people`
              }
              caption={`Top ${DASHBOARD_PEOPLE_LIMIT} people by ${sort.key.replaceAll('_', ' ')}`}
              emptyText="No contributors in this range."
            />
          </CardContent>
        </Card>
      </section>
      <ModulesSection owner={owner} name={name} dashboard={dashboard} />
      <Clusters owner={owner} name={name} clusters={dashboard.clusters} range={range} />
      <RecentPrs
        owner={owner}
        name={name}
        prs={dashboard.recentPrs}
        slots={dashboard.slots}
        range={range}
      />
      <BotsTable
        owner={owner}
        name={name}
        bots={dashboard.bots.rows}
        total={dashboard.bots.total}
        range={range}
      />
    </Page>
  );
}
