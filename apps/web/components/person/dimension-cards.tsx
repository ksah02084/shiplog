import type { PersonInRepo, RepoRef } from '@shiplog/db/read';
import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  formatDate,
  formatInteger,
  formatLines,
  formatNumber,
  formatShare,
} from '../../lib/format';
import {
  type DimensionId,
  dimensionOrder,
  isReviewerFirst,
  sparkValues,
  stripWeeks,
} from '../../lib/person-view';
import { methodologyPath, personPath } from '../../lib/urls';
import { RISK_LABELS } from '../charts/areas-treemap';
import { AreaLink, PersonLink, PrLink } from '../data/entity-links';
import { StatTile } from '../data/stat-tile';
import { AllTimeBadge, AsOfHeadBadge, SampledBadge } from '../ui/badge';
import { Card } from '../ui/card';
import { ActivityStripView } from './activity-strip-view';
import { Evidence, Fact } from './fact';
import { KindBars } from './kind-bars-view';

type Overview = Extract<PersonInRepo, { tab: 'overview' }>;

interface CardsProps {
  repo: RepoRef;
  profile: Overview;
  range: string;
}

interface ShellProps {
  id: DimensionId;
  title: string;
  /** One sentence on what the dimension answers. */
  summary: string;
  badge?: ReactNode;
  children: ReactNode;
}

const ANCHORS: Record<DimensionId, string> = {
  footprint: 'footprint',
  knowledge: 'knowledge',
  delivery: 'delivery',
  collaboration: 'collaboration',
  durability: 'durability',
  sustainability: 'sustainability',
};

function Shell({ id, title, summary, badge, children }: ShellProps) {
  const heading = `dimension-${id}`;
  return (
    <li className="mb-4 min-w-0 break-inside-avoid">
      <Card>
        <section aria-labelledby={heading} className="flex flex-col gap-4 p-4">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={heading} className="flex items-center gap-2 text-sm font-semibold">
                {id === 'knowledge' ? (
                  <TriangleAlert className="size-4 text-warn" aria-hidden="true" />
                ) : null}
                {title}
              </h3>
              {badge}
            </div>
            <p className="text-xs text-fg-muted">{summary}</p>
          </div>
          {children}
          <p className="mt-auto pt-1 text-xs">
            <Link href={methodologyPath(ANCHORS[id])} prefetch={false}>
              How {title} is defined
            </Link>
          </p>
        </section>
      </Card>
    </li>
  );
}

function FactList({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3">{children}</dl>;
}

const ListItems = ({ children }: { children: ReactNode }) => (
  <ul className="flex flex-col gap-1.5">{children}</ul>
);

/** Footprint (METRICS 7.1): the share of today's code and where it lives. A HEAD snapshot. */
function FootprintCard({ repo, profile, range }: CardsProps) {
  const { facts, evidence } = profile.overview;
  const { owner, name } = repo;
  const snapshot = <AsOfHeadBadge />;
  const sampled = profile.run.ownershipMethod === 'sampled';
  return (
    <Shell
      id="footprint"
      title="Footprint"
      summary="What part of today's code this person wrote."
      badge={sampled ? <SampledBadge coverage={profile.run.ownershipCoverage ?? 0} /> : undefined}
    >
      <FactList>
        <Fact
          metricId="surviving_share"
          node={formatShare(facts.survivingShare)}
          badge={snapshot}
        />
        <Fact metricId="modules_top_owner" value={facts.modulesTopOwner} badge={snapshot} />
      </FactList>
      <Evidence title="Where their code lives">
        {evidence.footprintAreas.length === 0 ? (
          <p className="text-fg-muted">No surviving code is attributed to this person.</p>
        ) : (
          <ListItems>
            {evidence.footprintAreas.map((area) => (
              <li key={area.path} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-all">
                  <AreaLink owner={owner} name={name} path={area.path} range={range}>
                    {area.path === '' ? '(root)' : area.path}
                  </AreaLink>
                </span>
                <span className="text-xs text-fg-muted tabular">
                  {formatLines(area.survivingLines)} · {formatShare(area.share)} of the area
                </span>
              </li>
            ))}
          </ListItems>
        )}
      </Evidence>
    </Shell>
  );
}

/** Knowledge concentration (METRICS 7.2): a project risk, neutral and never a leaderboard. */
function KnowledgeCard({ repo, profile, range }: CardsProps) {
  const { facts, evidence } = profile.overview;
  const { owner, name } = repo;
  const snapshot = <AsOfHeadBadge />;
  const sampled = profile.run.ownershipMethod === 'sampled';
  const more = evidence.soleKnowledgeTotal - evidence.soleKnowledge.length;
  return (
    <Shell
      id="knowledge"
      title="Knowledge concentration"
      summary="Knowledge risk for the project, not a performance measure."
      badge={sampled ? <SampledBadge coverage={profile.run.ownershipCoverage ?? 0} /> : undefined}
    >
      <FactList>
        <Fact
          metricId="modules_sole_knowledge"
          value={facts.modulesSoleKnowledge}
          badge={snapshot}
        />
      </FactList>
      <Evidence title="Modules that depend on this person alone">
        {evidence.soleKnowledge.length === 0 ? (
          <p className="text-fg-muted">No module depends on this person alone.</p>
        ) : (
          <>
            <ListItems>
              {evidence.soleKnowledge.map((module) => (
                <li key={module.path} className="flex flex-col gap-0.5">
                  <span className="break-all">
                    <AreaLink owner={owner} name={name} path={module.path} range={range}>
                      {module.path === '' ? '(root)' : module.path}
                    </AreaLink>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted tabular">
                    {module.risk === 'none' ? null : (
                      <span className="inline-flex items-center gap-1 font-medium text-fg">
                        <TriangleAlert className="size-3.5 text-warn" aria-hidden="true" />
                        {RISK_LABELS[module.risk]}
                      </span>
                    )}
                    {formatLines(module.ownershipLines)}
                    {module.share === null ? '' : ` · ${formatShare(module.share)} held`}
                    {module.lastActiveAt ? ` · last active ${formatDate(module.lastActiveAt)}` : ''}
                  </span>
                </li>
              ))}
            </ListItems>
            {more > 0 ? (
              <p className="text-xs text-fg-muted">and {more} more, listed by path</p>
            ) : null}
          </>
        )}
      </Evidence>
    </Shell>
  );
}

const issueUrl = (repo: RepoRef, number: number) =>
  `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}`;

/** Delivery (METRICS 7.3): merged PRs by kind and the issues they closed. Follows the range. */
function DeliveryCard({ repo, profile, range }: CardsProps) {
  const { facts, evidence } = profile.overview;
  const { owner, name } = repo;
  return (
    <Shell
      id="delivery"
      title="Delivery"
      summary="Pull requests merged, the work they were, and the issues they closed."
    >
      <FactList>
        <Fact metricId="prs_merged" value={facts.prsMerged} />
        <Fact
          metricId="issues_closed"
          value={facts.issuesClosed}
          detail={
            facts.issuesClosed > 0
              ? `engagement-weighted: ${formatNumber(Math.round(facts.issuesClosedWeighted * 10) / 10)}`
              : undefined
          }
        />
        <Fact
          metricId="pr_median_hours_to_merge"
          node={
            facts.medianHoursToMerge === null ? '—' : `${Math.round(facts.medianHoursToMerge)} h`
          }
          badge={range !== 'all' ? <AllTimeBadge /> : null}
          detail="Context only: depends on team process."
        />
      </FactList>
      {facts.prsByKind.length > 0 ? (
        <Evidence title="Merged PRs by kind">
          <KindBars kinds={facts.prsByKind} />
        </Evidence>
      ) : null}
      <Evidence title="Largest changes">
        {evidence.largestPrs.length === 0 ? (
          <p className="text-fg-muted">No merged pull requests in this range.</p>
        ) : (
          <ListItems>
            {evidence.largestPrs.map((pr) => (
              <li key={pr.number} className="flex flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <PrLink owner={owner} name={name} number={pr.number} />
                  <span className="min-w-0 break-words">{pr.title}</span>
                </span>
                <span className="text-xs text-fg-muted tabular">
                  {pr.kind} · {formatInteger(pr.linesEffective)} effective lines · merged{' '}
                  {formatDate(pr.mergedAt)}
                </span>
              </li>
            ))}
          </ListItems>
        )}
      </Evidence>
      {evidence.closedIssues.length > 0 ? (
        <Evidence title="Issues closed">
          <ListItems>
            {evidence.closedIssues.map((issue) => (
              <li key={issue.number} className="flex flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <a
                    href={issueUrl(repo, issue.number)}
                    rel="noopener noreferrer"
                    className="font-mono text-[0.92em]"
                  >
                    #{issue.number}
                    <span className="sr-only"> on GitHub</span>
                  </a>
                  <span className="min-w-0 break-words">{issue.title}</span>
                </span>
                <span className="text-xs text-fg-muted tabular">
                  weight {(Math.round(issue.weight * 10) / 10).toFixed(1)}
                </span>
              </li>
            ))}
          </ListItems>
        </Evidence>
      ) : null}
    </Shell>
  );
}

/** Collaboration (METRICS 7.4): reviews, reach and first responses. Follows the range. */
function CollaborationCard({ repo, profile, range }: CardsProps) {
  const { facts, evidence } = profile.overview;
  const { owner, name } = repo;
  return (
    <Shell
      id="collaboration"
      title="Collaboration"
      summary="Reviews of other people's pull requests and how quickly they responded."
    >
      <FactList>
        <Fact metricId="reviews_substantive" value={facts.reviewsSubstantive} />
        <Fact metricId="reviews_approval_only" value={facts.reviewsApprovalOnly} />
        <Fact metricId="authors_reviewed" value={facts.authorsReviewed} />
        <Fact metricId="first_responses" value={facts.firstResponses} />
      </FactList>
      <Evidence title="Recently reviewed">
        {evidence.reviewedPrs.length === 0 ? (
          <p className="text-fg-muted">No reviews in this range.</p>
        ) : (
          <>
            <ListItems>
              {evidence.reviewedPrs.map((pr) => (
                <li key={pr.number} className="flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <PrLink owner={owner} name={name} number={pr.number} />
                    <span className="min-w-0 break-words">{pr.title}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                    <span className="font-medium text-fg">
                      {pr.marker === 'substantive' ? 'Substantive' : 'Approval only'}
                    </span>
                    {pr.firstResponder ? <span>First response</span> : null}
                    {pr.author ? (
                      pr.author.linked ? (
                        <span>
                          by{' '}
                          <PersonLink
                            owner={owner}
                            name={name}
                            identity={pr.author.identity}
                            range={range}
                          >
                            {pr.author.displayName}
                          </PersonLink>
                        </span>
                      ) : (
                        <span>by {pr.author.displayName}</span>
                      )
                    ) : null}
                  </span>
                </li>
              ))}
            </ListItems>
            <p className="text-xs">
              <Link
                href={personPath(owner, name, profile.person.identity, { range, tab: 'reviews' })}
                prefetch={false}
              >
                All reviews
              </Link>
            </p>
          </>
        )}
      </Evidence>
    </Shell>
  );
}

/** Durability (METRICS 7.5): how well code holds up, described as code and not as people. */
function DurabilityCard({ repo, profile, range }: CardsProps) {
  const { facts, evidence } = profile.overview;
  const { owner, name } = repo;
  const allTime = range !== 'all' ? <AllTimeBadge /> : null;
  const sampled = profile.run.ownershipMethod === 'sampled';
  const churnSplit = facts.churnLinesSelf + facts.churnLinesOthers;
  return (
    <Shell
      id="durability"
      title="Durability"
      summary="How well the code written holds up. Reverts and rewrites are normal engineering: this describes code, not people."
      badge={sampled ? <SampledBadge coverage={profile.run.ownershipCoverage ?? 0} /> : undefined}
    >
      <FactList>
        <Fact
          metricId="survival_rate"
          node={facts.survivalRate === null ? '—' : formatShare(facts.survivalRate)}
          detail={
            facts.survivalRate === null
              ? 'Needs at least 50 lines written.'
              : range === 'all'
                ? 'Of the code written.'
                : 'Of the code written in this range.'
          }
        />
        <Fact
          metricId="surviving_lines"
          value={facts.survivingLines}
          detail="Still in the code at HEAD."
        />
        <Fact
          metricId="churn_rate"
          node={facts.churnRate === null ? '—' : formatShare(facts.churnRate)}
          badge={allTime}
          detail={
            churnSplit > 0
              ? `${formatInteger(facts.churnLinesSelf)} lines by themselves, ${formatInteger(facts.churnLinesOthers)} by others`
              : 'Context only.'
          }
        />
        <Fact metricId="commits_reverted" value={facts.commitsReverted} badge={allTime} />
      </FactList>
      <Evidence title="Reverted pull requests" badge={range !== 'all' ? <AllTimeBadge /> : null}>
        {evidence.revertedPrs.length === 0 ? (
          <p className="text-fg-muted">No pull request was reverted.</p>
        ) : (
          <ListItems>
            {evidence.revertedPrs.map((pr) => (
              <li key={pr.number} className="flex flex-wrap items-baseline gap-x-2">
                <PrLink owner={owner} name={name} number={pr.number} />
                <span className="min-w-0 break-words">{pr.title}</span>
              </li>
            ))}
          </ListItems>
        )}
      </Evidence>
    </Shell>
  );
}

/** Sustainability (METRICS 7.6): tenure, active weeks and the weekly activity strip. */
function SustainabilityCard({ profile, range }: CardsProps) {
  const { facts } = profile.overview;
  const strip = stripWeeks(profile.overview, range === 'all');
  const allTime = range !== 'all' ? <AllTimeBadge /> : null;
  return (
    <Shell
      id="sustainability"
      title="Sustainability"
      summary="How long and how steadily this person has contributed."
    >
      <FactList>
        <Fact metricId="tenure_days" value={facts.tenureDays} badge={allTime} />
        <Fact metricId="active_weeks" value={facts.activeWeeks} />
        <Fact metricId="active_week_ratio" value={facts.activeWeekRatio} badge={allTime} />
        <Fact
          metricId="last_contribution_at"
          value={facts.lastContributionAt.getTime()}
          badge={allTime}
        />
      </FactList>
      <Evidence title="Weeks with a contribution">
        <ActivityStripView weeks={strip.weeks} active={strip.active} />
      </Evidence>
    </Shell>
  );
}

const CARDS: Record<DimensionId, (props: CardsProps) => ReactNode> = {
  footprint: FootprintCard,
  knowledge: KnowledgeCard,
  delivery: DeliveryCard,
  collaboration: CollaborationCard,
  durability: DurabilityCard,
  sustainability: SustainabilityCard,
};

/**
 * The six impact cards (UI 4.5, METRICS 7), in a fixed order (collaboration first for a
 * reviewer-first profile). Each shows two to four facts with their drawers and up to five
 * evidence links; nothing is combined into a score (ADR 0005).
 */
export function DimensionCards(props: CardsProps) {
  const order = dimensionOrder(isReviewerFirst(props.profile.header));
  return (
    <section aria-labelledby="impact-heading" className="flex flex-col gap-3">
      <h2 id="impact-heading" className="text-base font-semibold">
        Impact
      </h2>
      <p className="text-xs text-fg-muted">
        Six separate dimensions, each with its evidence. They are not added up or ranked.
        {props.range !== 'all' ? ' Snapshots and all-time figures are marked.' : ''}
      </p>
      <ul className="gap-4 md:columns-2 xl:columns-3">
        {order.map((id) => {
          const Card = CARDS[id];
          return <Card key={id} {...props} />;
        })}
      </ul>
    </section>
  );
}

/** Volume figures that belong to no dimension (lines are context, METRICS 1): a row of tiles. */
export function KeyFigures({ profile }: { profile: Overview }) {
  const { facts, weekly, sparkWeekCount } = profile.overview;
  return (
    <section aria-labelledby="key-figures-heading" className="flex flex-col gap-2">
      <h2 id="key-figures-heading" className="sr-only">
        Key figures
      </h2>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          metricId="commits"
          value={facts.commits}
          series={sparkValues(weekly.commits, sparkWeekCount)}
        />
        <StatTile
          metricId="lines_added_effective"
          value={facts.linesAdded}
          valueNode={
            <span className="tabular">
              <span title={`${formatInteger(facts.linesAdded)} lines added`}>
                +{formatNumber(facts.linesAdded)}
              </span>
              <span className="text-fg-muted"> / </span>
              <span title={`${formatInteger(facts.linesDeleted)} lines removed`}>
                −{formatNumber(facts.linesDeleted)}
              </span>
            </span>
          }
          series={sparkValues(weekly.lines, sparkWeekCount)}
          seriesNoun="Effective lines added"
        />
        <StatTile
          metricId="prs_opened"
          value={facts.prsOpened}
          series={sparkValues(weekly.opened, sparkWeekCount)}
        />
        <StatTile metricId="files_touched" value={facts.filesTouched} badge={<AllTimeBadge />} />
      </ul>
      <p className="text-xs text-fg-muted">
        Lines are context, not credit: read them next to the durability and delivery evidence below.
        Sparklines stop before the week the analysis finished, which is incomplete.
      </p>
    </section>
  );
}
