import type { DashboardPr, PersonSlot } from '@shiplog/db/read';
import { slotOf } from '../../lib/dashboard-view';
import { formatDate } from '../../lib/format';
import { slotClass } from '../charts/palette';
import { PersonLink, PrLink } from '../data/entity-links';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/** The newest merged PRs (UI 4.3 item 7): number, title, kind, one-line summary and credited authors. */
export function RecentPrs({
  owner,
  name,
  prs,
  slots,
  range,
}: {
  owner: string;
  name: string;
  prs: readonly DashboardPr[];
  slots: readonly PersonSlot[];
  range: string;
}) {
  return (
    <section aria-labelledby="prs-heading">
      <Card>
        <CardHeader>
          <CardTitle id="prs-heading">Recent merged PRs</CardTitle>
        </CardHeader>
        <CardContent>
          {prs.length === 0 ? (
            <p className="text-fg-muted">No merged pull requests in this range.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {prs.map((pr) => (
                <li key={pr.number} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <PrLink owner={owner} name={name} number={pr.number} />
                    <span className="min-w-0 font-medium break-words">{pr.title}</span>
                    <Badge>{pr.kind}</Badge>
                    <span className="text-xs text-fg-muted">{formatDate(pr.mergedAt)}</span>
                  </div>
                  {pr.summary ? <p className="text-fg-muted">{pr.summary}</p> : null}
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                    {pr.authors.map((author) => (
                      <span
                        key={author.personId}
                        className="inline-flex min-h-[24px] items-center gap-1.5"
                      >
                        <span
                          aria-hidden="true"
                          className={`size-2 rounded-[2px] ${slotClass(slotOf(author.personId, slots))}`}
                        />
                        <PersonLink
                          owner={owner}
                          name={name}
                          identity={author.identity}
                          range={range}
                        >
                          {author.displayName}
                        </PersonLink>
                      </span>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
