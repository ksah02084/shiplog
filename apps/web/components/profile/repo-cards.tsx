import type { Profile, ProfileRepo } from '@shiplog/db/read';
import Link from 'next/link';
import { formatDate, formatPeriod, formatRangeLabel, formatShare } from '../../lib/format';
import { methodologyPath, personPath, proofCardPath, repoPath } from '../../lib/urls';
import { Fact } from '../person/fact';
import { AllTimeBadge, AsOfHeadBadge, SampledBadge } from '../ui/badge';
import { Card } from '../ui/card';

function RepoCard({
  repo,
  identity,
  range,
}: {
  repo: ProfileRepo;
  identity: string;
  range: string;
}) {
  const { owner, name } = repo;
  const ranged = range !== 'all';
  const heading = `repo-${owner}-${name}`;
  return (
    <li className="min-w-0">
      <Card>
        <section aria-labelledby={heading} className="flex flex-col gap-4 p-4">
          <div className="flex flex-col gap-1">
            <h3 id={heading} className="text-base font-semibold break-all">
              <Link
                href={repoPath(owner, name)}
                prefetch={false}
                className="font-mono text-[0.95em]"
              >
                {owner}/{name}
              </Link>
            </h3>
            <p className="text-xs text-fg-muted">
              {formatPeriod(repo.firstContributionAt, repo.lastContributionAt)} · data as of{' '}
              {formatDate(repo.asOf)}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Fact metricId="prs_merged" value={repo.prsMerged} />
            <Fact metricId="reviews_substantive" value={repo.reviewsSubstantive} />
            <Fact metricId="issues_closed" value={repo.issuesClosed} />
            <Fact
              metricId="surviving_share"
              node={formatShare(repo.survivingShare)}
              badge={<AsOfHeadBadge />}
            />
          </dl>
          {repo.ownershipSampledCoverage !== null ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <SampledBadge coverage={repo.ownershipSampledCoverage} />
              The share of current code is extrapolated from the files that were analyzed.
            </p>
          ) : null}
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm print:hidden">
            <Link href={personPath(owner, name, identity, { range })} prefetch={false}>
              Full profile in {name}
            </Link>
            <Link href={proofCardPath(identity, owner, name)} prefetch={false}>
              Proof card
            </Link>
          </p>
          {ranged ? (
            <p className="text-xs text-fg-subtle">
              Counts are for {formatRangeLabel(range)}; the share of current code is not affected by
              the range.
            </p>
          ) : null}
        </section>
      </Card>
    </li>
  );
}

/**
 * One card per public repository with activity (UI 4.8): its counts (which follow the range), the
 * share of current code (a HEAD snapshot, never ranged) and the links to the person page and the
 * proof card.
 */
export function RepoCards({ profile }: { profile: Profile }) {
  if (profile.repos.length === 0) {
    return (
      <p className="text-fg-muted">
        No activity in {formatRangeLabel(profile.range)} in any public repository.
      </p>
    );
  }
  return (
    <section aria-labelledby="repos-heading" className="flex flex-col gap-3">
      <h2 id="repos-heading" className="text-base font-semibold">
        Repositories
      </h2>
      <ul className="flex flex-col gap-4" aria-label="Repositories">
        {profile.repos.map((repo) => (
          <RepoCard
            key={`${repo.owner}/${repo.name}`}
            repo={repo}
            identity={profile.person.identity}
            range={profile.range}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * The totals line: explicitly "Sum across N repositories", and only additive counts. A share of
 * current code, an active-weeks figure or any ratio is per repository and is never added.
 */
export function Totals({ profile }: { profile: Profile }) {
  const { totals, range } = profile;
  if (totals.repositories === 0) return null;
  const noun = totals.repositories === 1 ? 'repository' : 'repositories';
  return (
    <section aria-labelledby="totals-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="totals-heading" className="text-base font-semibold">
          Sum across {totals.repositories} {noun}
        </h2>
        {range === 'all' ? <AllTimeBadge /> : null}
      </div>
      <Card>
        <dl className="grid grid-cols-3 gap-x-3 gap-y-4 p-3 sm:gap-x-4 sm:p-4">
          <Fact metricId="prs_merged" value={totals.prsMerged} />
          <Fact metricId="reviews_substantive" value={totals.reviewsSubstantive} />
          <Fact metricId="issues_closed" value={totals.issuesClosed} />
        </dl>
      </Card>
      <p className="text-xs text-fg-muted">
        Only counts are added. Shares of current code and other ratios belong to one repository and
        are not summed.{' '}
        <Link href={methodologyPath()} prefetch={false}>
          How the numbers are computed
        </Link>
        {profile.truncated ? ' · Only the most recently active repositories are listed.' : ''}
      </p>
    </section>
  );
}
