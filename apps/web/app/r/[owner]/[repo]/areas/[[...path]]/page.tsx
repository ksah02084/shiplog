import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AreaActivity } from '../../../../../../components/area/area-activity';
import { AreaHeader } from '../../../../../../components/area/area-header';
import { AreaPrs } from '../../../../../../components/area/area-prs';
import { ChildrenTable } from '../../../../../../components/area/children-table';
import { ModulePanel } from '../../../../../../components/area/module-panel';
import { OwnershipSection } from '../../../../../../components/area/ownership-section';
import { ModulesTable } from '../../../../../../components/dashboard/modules-table';
import { RepoBanners } from '../../../../../../components/dashboard/repo-banners';
import { HowComputed } from '../../../../../../components/data/how-computed';
import { repoUnavailableView } from '../../../../../../components/data/repo-unavailable';
import { Page } from '../../../../../../components/layout/page';
import { AsOfHeadBadge } from '../../../../../../components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../../../components/ui/card';
import { parseAreaView } from '../../../../../../lib/area-params';
import { getAreaDetail, getLatestRunFor, getRepoByName } from '../../../../../../lib/data';
import { repoPageTitle } from '../../../../../../lib/page-title';
import { decideRepoPage } from '../../../../../../lib/repo-page';
import { areaPath } from '../../../../../../lib/urls';
import {
  decodeSegment,
  parseRepoParams,
  type SearchParams,
} from '../../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string; path?: string[] }>;
  searchParams: Promise<SearchParams>;
}

/** The directory the address names: each segment percent-decoded once. */
function pathOf(segments: readonly string[] | undefined): string {
  return (segments ?? []).map(decodeSegment).join('/');
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo, path } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) return { title: 'Not found' };
  const directory = pathOf(path);
  return {
    title: await repoPageTitle(
      target,
      (repoName) => `${directory === '' ? 'Areas' : directory} · ${repoName}`,
      'Areas · private repository',
    ),
  };
}

/**
 * An area: one directory of the live run (UI 4.6). Server component: it resolves the address
 * (unknown repository, active, failed or replaced run, rename; the layout already answered 404 for
 * a directory the run does not have), canonicalizes the view parameters, reads the area once and
 * renders every section from that one DTO. Only the charts, the range picker and the drawers are
 * client components.
 */
export default async function AreaPage({ params, searchParams }: PageProps) {
  const { owner: rawOwner, repo: rawRepo, path } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target) notFound();
  const directory = pathOf(path);

  const parsed = parseAreaView(await searchParams);
  if (parsed.requestedQuery !== parsed.canonicalQuery) {
    redirect(`${areaPath(target.owner, target.name, directory)}${parsed.canonicalQuery}`);
  }
  const { view } = parsed;

  const [repo, latest] = await Promise.all([
    getRepoByName(target.owner, target.name),
    getLatestRunFor(target.owner, target.name),
  ]);
  const decision = decideRepoPage({ target, repo, latest });
  const unavailable = repoUnavailableView(decision, target);
  if (unavailable) return unavailable;
  if (decision.kind !== 'live') notFound();

  const detail = await getAreaDetail({
    runId: decision.runId,
    path: directory,
    range: view.range,
    metric: view.metric,
    sort: view.sort ?? undefined,
    dir: view.dir ?? undefined,
    page: view.page,
  });
  if (!detail) notFound();

  const { owner, name } = decision.repo;
  const range = detail.range?.param ?? 'all';
  const kept = { metric: view.metric, sort: view.sort ?? undefined, dir: view.dir ?? undefined };
  return (
    <Page>
      <AreaHeader repo={decision.repo} detail={detail} range={range} kept={kept} />
      <RepoBanners run={detail.run} notice={decision.notice} />
      <OwnershipSection owner={owner} name={name} detail={detail} range={range} />
      {detail.modules ? (
        <section aria-labelledby="modules-heading">
          <Card>
            <CardHeader className="flex-wrap">
              <CardTitle id="modules-heading">Modules</CardTitle>
              <div className="flex items-center gap-2">
                <AsOfHeadBadge />
                <HowComputed metricId="ownership_lines" />
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-fg-muted">
                The repository's modules, each with the figures of its own files. The root module
                holds only the files that belong to no other module, so it has no owner figures of
                its own.
              </p>
              <ModulesTable
                owner={owner}
                name={name}
                modules={detail.modules}
                slots={detail.slots}
                range={range}
                caption="Modules with size, top owner, bus factor and risk"
                showCoverage={detail.modules.some((module) => module.coverage < 0.999)}
              />
            </CardContent>
          </Card>
        </section>
      ) : null}
      {detail.modulePanel ? (
        <ModulePanel owner={owner} name={name} panel={detail.modulePanel} range={range} />
      ) : null}
      <ChildrenTable owner={owner} name={name} detail={detail} range={range} metric={view.metric} />
      <AreaActivity
        owner={owner}
        name={name}
        detail={detail}
        range={range}
        sort={view.sort ?? undefined}
        dir={view.dir ?? undefined}
      />
      <AreaPrs
        owner={owner}
        name={name}
        detail={detail}
        slots={detail.slots}
        range={range}
        view={{ metric: view.metric, sort: view.sort ?? undefined, dir: view.dir ?? undefined }}
      />
    </Page>
  );
}
