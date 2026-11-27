import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { BotsTable } from '../../../../../components/dashboard/bots-table';
import { OwnershipNotice } from '../../../../../components/dashboard/notices';
import { PEOPLE_GROUPS } from '../../../../../components/dashboard/people-columns';
import { PeopleTable } from '../../../../../components/dashboard/people-table';
import { RepoBanners } from '../../../../../components/dashboard/repo-banners';
import { buildRunDetails } from '../../../../../components/dashboard/run-details';
import { RunDetailsSheet } from '../../../../../components/dashboard/run-details-sheet';
import { AnalyzeForm } from '../../../../../components/data/analyze-form';
import { NotAnalyzed } from '../../../../../components/data/not-analyzed';
import { RangePicker } from '../../../../../components/data/range-picker';
import { ReplacedNotice } from '../../../../../components/data/replaced-notice';
import { TableFilter } from '../../../../../components/data/table-filter';
import { Page } from '../../../../../components/layout/page';
import { getLatestRunFor, getRepoByName, listRepoPeople } from '../../../../../lib/data';
import { formatInteger, formatWeekRange } from '../../../../../lib/format';
import { repoPageTitle } from '../../../../../lib/page-title';
import { decideRepoPage } from '../../../../../lib/repo-page';
import { peoplePath, repoPath } from '../../../../../lib/urls';
import {
  PEOPLE_PAGE_SORTS,
  parseListView,
  parseRepoParams,
  type SearchParams,
  sortParam,
} from '../../../../../lib/view-params';

interface PageProps {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { owner, repo } = await params;
  const target = parseRepoParams(owner, repo);
  if (!target) return { title: 'Not found' };
  return {
    title: await repoPageTitle(
      target,
      (repoName) => `People · ${repoName}`,
      'People · private repository',
    ),
  };
}

const TABLE_ID = 'people-table';

/**
 * All people of the live run (UI 4.4): a sortable table with every column grouped as Code,
 * Delivery, Collaboration and Sustainability, a client-side text filter, and the bots in a
 * collapsed table of their own. `range`, `sort` and `dir` live in the URL.
 */
export default async function PeoplePage({ params, searchParams }: PageProps) {
  const { owner: rawOwner, repo: rawRepo } = await params;
  const target = parseRepoParams(rawOwner, rawRepo);
  if (!target) notFound();

  const parsed = parseListView(await searchParams, PEOPLE_PAGE_SORTS, { metric: false });
  if (parsed.requestedQuery !== parsed.canonicalQuery) {
    redirect(
      `/r/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/people${parsed.canonicalQuery}`,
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
        <p role="alert" className="max-w-xl">
          The last analysis failed. {decision.message}
        </p>
        <AnalyzeForm repo={`${decision.owner}/${decision.name}`} submitLabel="Try again" />
      </Page>
    );
  }

  const { owner, name } = decision.repo;
  const listing = await listRepoPeople({
    runId: decision.runId,
    range: view.range,
    sort: view.sort ?? undefined,
    dir: view.dir ?? undefined,
  });
  if (!listing) notFound();

  const range = listing.range?.param ?? 'all';
  const { sort } = listing;
  const columns = PEOPLE_GROUPS.flatMap((group) => group.columns);

  return (
    <Page>
      <header className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm">
            <Link href={repoPath(owner, name, { range })} className="font-mono">
              {owner}/{name}
            </Link>
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">People</h1>
          <p className="text-sm">
            <RunDetailsSheet details={buildRunDetails(listing.run)} />
          </p>
          <p className="text-fg-muted">
            {formatInteger(listing.total)} contributors
            {listing.range
              ? ` active in the weeks of ${formatWeekRange(listing.range.fromWeek, listing.range.toWeek)}`
              : ''}
            . Sort by one column at a time; there is no combined score.
          </p>
        </div>
        <RangePicker
          path={peoplePath(owner, name)}
          range={range}
          kept={{ sort: view.sort ?? undefined, dir: view.dir ?? undefined }}
        />
      </header>
      <RepoBanners run={listing.run} notice={decision.notice} />
      <OwnershipNotice run={listing.run} />
      {listing.truncated ? (
        <p role="status" className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
          This repository has {formatInteger(listing.total)} contributors. The table shows the first{' '}
          {formatInteger(listing.people.length)} in the current order; sort by another column or
          narrow the date range to see the others.
        </p>
      ) : null}
      <section aria-labelledby="people-table-heading" className="flex flex-col gap-3">
        <h2 id="people-table-heading" className="sr-only">
          All people
        </h2>
        <TableFilter
          tableId={TABLE_ID}
          label="Filter by name or login"
          total={listing.people.length}
        />
        <div className="rounded-lg border border-border bg-surface p-2">
          <PeopleTable
            id={TABLE_ID}
            owner={owner}
            name={name}
            rows={listing.people}
            slots={listing.slots}
            range={range}
            columns={columns}
            grouped
            sort={sort}
            sortHref={(key, nextDir) =>
              peoplePath(owner, name, { range, sort: sortParam(key), dir: nextDir })
            }
            caption="All people, grouped by Code, Delivery, Collaboration and Sustainability"
            emptyText="No contributors in this range."
          />
        </div>
      </section>
      <BotsTable
        owner={owner}
        name={name}
        bots={listing.bots}
        total={listing.bots.length}
        range={range}
      />
    </Page>
  );
}
