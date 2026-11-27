import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { OwnershipNotice } from '../../../../../../components/dashboard/notices';
import { RepoBanners } from '../../../../../../components/dashboard/repo-banners';
import { AnalyzeForm } from '../../../../../../components/data/analyze-form';
import { NotAnalyzed } from '../../../../../../components/data/not-analyzed';
import { ReplacedNotice } from '../../../../../../components/data/replaced-notice';
import { Page } from '../../../../../../components/layout/page';
import { PersonActivity } from '../../../../../../components/person/activity-section';
import { AreasTab } from '../../../../../../components/person/areas-tab';
import { Built } from '../../../../../../components/person/built-section';
import { DimensionCards, KeyFigures } from '../../../../../../components/person/dimension-cards';
import { Narrative } from '../../../../../../components/person/narrative';
import { PersonHeader } from '../../../../../../components/person/person-header';
import { PersonTabs } from '../../../../../../components/person/person-tabs';
import { PrsTab } from '../../../../../../components/person/prs-tab';
import { ReviewsTab } from '../../../../../../components/person/reviews-tab';
import { WorksWith } from '../../../../../../components/person/works-with';
import {
  getLatestRunFor,
  getPersonInRepo,
  getPersonRef,
  getRepoByName,
} from '../../../../../../lib/data';
import { pageMetadata } from '../../../../../../lib/page-metadata';
import { parsePersonView } from '../../../../../../lib/person-params';
import { decideRepoPage } from '../../../../../../lib/repo-page';
import { personPath } from '../../../../../../lib/urls';
import {
  decodeSegment,
  parseRepoParams,
  type SearchParams,
} from '../../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string; login: string }>;
  searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo, login } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) return { title: 'Not found' };
  const known = await getRepoByName(target.owner, target.name);
  const person = known?.liveRunId
    ? await getPersonRef(known.liveRunId, decodeSegment(login))
    : null;
  const repoName = `${known?.owner ?? target.owner}/${known?.name ?? target.name}`;
  if (known?.isPrivate) return { title: 'Contributor · private repository' };
  if (!known || !person) return { title: `People · ${repoName}` };
  const title = `${person.displayName} · ${repoName}`;
  return pageMetadata({
    title,
    description: `${person.displayName} in ${repoName}: six evidence-backed dimensions of contribution, each with its definition. Counts from git and pull request history, not a score.`,
    path: personPath(known.owner, known.name, person.identity),
  });
}

/**
 * A person in a repository (UI 4.5). Server component: it resolves the address (unknown repository,
 * active, failed or replaced run, rename), canonicalizes the view parameters, reads the person of
 * the live run once and renders the requested tab from that one DTO. Only the charts, the range
 * picker, the drawers and the copy button are client components.
 */
export default async function PersonPage({ params, searchParams }: PageProps) {
  const { owner: rawOwner, repo: rawRepo, login } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target) notFound();
  const slug = decodeSegment(login);

  const parsed = parsePersonView(await searchParams);
  if (parsed.requestedQuery !== parsed.canonicalQuery) {
    redirect(
      `/r/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/people/${encodeURIComponent(slug)}${parsed.canonicalQuery}`,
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

  const person = await getPersonRef(decision.runId, slug);
  if (!person) notFound();
  const profile = await getPersonInRepo({
    runId: decision.runId,
    personId: person.personId,
    range: view.range,
    tab: view.tab,
    sort: view.sort ?? undefined,
    dir: view.dir ?? undefined,
  });
  if (!profile) notFound();

  const { owner, name } = decision.repo;
  const range = profile.range?.param ?? 'all';
  const { identity } = profile.person;
  const kept = {
    tab: view.tab === 'overview' ? undefined : view.tab,
    metric: view.tab === 'overview' ? view.metric : undefined,
    sort: view.sort ?? undefined,
    dir: view.dir ?? undefined,
  };
  return (
    <Page>
      <PersonHeader repo={decision.repo} profile={profile} range={range} kept={kept} />
      <RepoBanners run={profile.run} notice={decision.notice} />
      <OwnershipNotice run={profile.run} />
      <PersonTabs
        owner={owner}
        name={name}
        identity={identity}
        active={profile.tab}
        range={range}
      />
      {profile.tab === 'overview' ? (
        <>
          {profile.overview.narrative ? (
            <Narrative owner={owner} name={name} narrative={profile.overview.narrative} />
          ) : null}
          <KeyFigures profile={profile} />
          <DimensionCards repo={decision.repo} profile={profile} range={range} />
          {profile.person.kind === 'user' && !profile.person.isBot ? (
            <WorksWith
              owner={owner}
              name={name}
              identity={identity}
              collaborators={profile.overview.collaborators}
              range={range}
            />
          ) : null}
          <PersonActivity
            owner={owner}
            name={name}
            identity={identity}
            displayName={profile.person.displayName}
            overview={profile.overview}
            metric={view.metric}
            range={range}
          />
          <Built owner={owner} name={name} clusters={profile.overview.clusters} range={range} />
        </>
      ) : null}
      {profile.tab === 'prs' ? (
        <PrsTab owner={owner} name={name} person={profile.person} tab={profile.prs} range={range} />
      ) : null}
      {profile.tab === 'reviews' ? (
        <ReviewsTab
          owner={owner}
          name={name}
          person={profile.person}
          tab={profile.reviews}
          range={range}
        />
      ) : null}
      {profile.tab === 'areas' ? (
        <AreasTab
          owner={owner}
          name={name}
          person={profile.person}
          tab={profile.areas}
          range={range}
        />
      ) : null}
    </Page>
  );
}
