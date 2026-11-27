import type { PersonInRepo, RepoRef } from '@shiplog/db/read';
import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { formatDate, formatInteger } from '../../lib/format';
import type { KeptParams } from '../../lib/range-href';
import { peoplePath, personPath, proofCardPath, repoPath } from '../../lib/urls';
import { buildRunDetails } from '../dashboard/run-details';
import { RunDetailsSheet } from '../dashboard/run-details-sheet';
import { Avatar } from '../data/avatar';
import { RangePicker } from '../data/range-picker';
import { BotBadge, UnlinkedBadge } from '../ui/badge';
import { Button } from '../ui/button';
import { CopyLinkButton } from './copy-link-button';

interface PersonHeaderProps {
  repo: RepoRef;
  profile: Pick<PersonInRepo, 'run' | 'person' | 'header'>;
  range: string;
  /** Other view parameters the range links keep (`tab`, `metric`, `sort`, `dir`). */
  kept: KeptParams;
}

/**
 * Profile header (UI 4.5): breadcrumb, avatar, name, @login (an external link for GitHub users),
 * badges, first to last contribution, active weeks, "Proof card" (for linked users only: bots and
 * unlinked identities have no `/u/` page), "Copy link", the "Data as of" line and the range picker.
 */
export function PersonHeader({ repo, profile, range, kept }: PersonHeaderProps) {
  const { person, header, run } = profile;
  const { owner, name } = repo;
  return (
    <header className="flex flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <li>
            <Link href={repoPath(owner, name, { range })} className="font-mono" prefetch={false}>
              {owner}/{name}
            </Link>
          </li>
          <li aria-hidden="true" className="text-fg-subtle">
            /
          </li>
          <li>
            <Link href={peoplePath(owner, name, { range })} prefetch={false}>
              People
            </Link>
          </li>
        </ol>
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar name={person.displayName} url={person.avatarUrl} size="lg" />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight break-words">
                {person.displayName}
              </h1>
              {person.kind === 'unlinked' ? <UnlinkedBadge /> : null}
              {person.isBot ? <BotBadge /> : null}
            </div>
            {person.kind === 'user' && person.login ? (
              <p className="text-sm">
                <a
                  href={`https://github.com/${encodeURIComponent(person.login)}`}
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 break-all"
                >
                  @{person.login}
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="sr-only"> on GitHub</span>
                </a>
              </p>
            ) : null}
            {person.kind === 'unlinked' ? (
              <p className="max-w-2xl text-sm text-fg-muted">
                No GitHub account matched this identity. Add a .mailmap entry to merge it with
                another.
              </p>
            ) : null}
            {person.isBot ? (
              <p className="max-w-2xl text-sm text-fg-muted">
                An automated account. Its activity is left out of the repository's contributor
                figures and listed under automated contributors on the dashboard.
              </p>
            ) : null}
            <p className="text-sm text-fg-muted">
              {formatDate(header.firstContributionAt)} to {formatDate(header.lastContributionAt)}
              {' · '}
              {formatInteger(header.activeWeeks)} active{' '}
              {header.activeWeeks === 1 ? 'week' : 'weeks'}
              {range === 'all' ? '' : ' overall'}
            </p>
            <p className="text-sm">
              <RunDetailsSheet details={buildRunDetails(run)} />
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {person.kind === 'user' && !person.isBot ? (
            <Button asChild variant="secondary" size="sm">
              <Link href={proofCardPath(person.identity, owner, name)} prefetch={false}>
                Proof card
              </Link>
            </Button>
          ) : null}
          <CopyLinkButton />
        </div>
      </div>
      <RangePicker path={personPath(owner, name, person.identity)} range={range} kept={kept} />
    </header>
  );
}
