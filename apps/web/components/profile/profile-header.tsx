import type { Profile } from '@shiplog/db/read';
import { ExternalLink } from 'lucide-react';
import { formatPeriod } from '../../lib/format';
import { profilePath } from '../../lib/urls';
import { Avatar } from '../data/avatar';
import { RangePicker } from '../data/range-picker';
import { CopyLinkButton } from '../person/copy-link-button';

/**
 * Header of the cross-repository profile (UI 4.8): avatar, name, @login (an external link),
 * first to last contribution across the public repositories, "Copy link" (the absolute canonical
 * URL) and the range picker.
 */
export function ProfileHeader({
  profile,
  canonicalUrl,
}: {
  profile: Pick<Profile, 'person' | 'period' | 'range'>;
  canonicalUrl: string;
}) {
  const { person, period, range } = profile;
  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar name={person.displayName} url={person.avatarUrl} size="lg" />
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight break-words">
              {person.displayName}
            </h1>
            {person.login ? (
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
            <p className="text-sm text-fg-muted">
              {formatPeriod(period.first, period.last)}
              {range === 'all' ? '' : ' overall'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <CopyLinkButton url={canonicalUrl} />
        </div>
      </div>
      <div className="print:hidden">
        <RangePicker path={profilePath(person.identity)} range={range} kept={{}} />
      </div>
    </header>
  );
}
