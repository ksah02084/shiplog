import type { PersonCollaborators, ReviewPartner } from '@shiplog/db/read';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatInteger } from '../../lib/format';
import { personPath } from '../../lib/urls';
import { Avatar } from '../data/avatar';
import { PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

interface WorksWithProps {
  owner: string;
  name: string;
  /** The profile's own identity, for the link to the reviews tab. */
  identity: string;
  collaborators: PersonCollaborators;
  range: string;
}

function Column({
  id,
  title,
  partners,
  total,
  empty,
  owner,
  name,
  range,
  footer,
}: {
  id: string;
  title: string;
  partners: readonly ReviewPartner[];
  total: number;
  empty: string;
  owner: string;
  name: string;
  range: string;
  footer?: ReactNode;
}) {
  const more = total - partners.length;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="text-xs font-medium text-fg-muted">
        {title}
      </h3>
      {partners.length === 0 ? (
        <p className="text-fg-muted">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {partners.map((partner) => (
            <li key={partner.personId} className="flex items-center gap-2">
              <Avatar name={partner.displayName} url={partner.avatarUrl} />
              <span className="min-w-0 flex-1 break-words">
                <PersonLink owner={owner} name={name} identity={partner.identity} range={range}>
                  {partner.displayName}
                </PersonLink>
              </span>
              <span className="shrink-0 text-xs text-fg-muted tabular">
                {formatInteger(partner.prs)} {partner.prs === 1 ? 'PR' : 'PRs'} ·{' '}
                {formatInteger(partner.substantive)} substantive
              </span>
            </li>
          ))}
        </ul>
      )}
      {more > 0 ? <p className="text-xs text-fg-muted">and {formatInteger(more)} more</p> : null}
      {footer}
    </section>
  );
}

/**
 * "Works most with" (UI 4.5, METRICS 5.2 review partners): the people whose PRs this person
 * reviewed and the people who reviewed theirs, top 5 each, one count per PR. Plain rows with no
 * bars or colours. Follows the date range. One line replaces both columns when both are empty.
 */
export function WorksWith({ owner, name, identity, collaborators, range }: WorksWithProps) {
  const { reviews, reviewedBy, reviewsTotal, reviewedByTotal } = collaborators;
  const none = reviews.length === 0 && reviewedBy.length === 0;
  return (
    <section aria-labelledby="works-with-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="works-with-heading">Works most with</CardTitle>
          <HowComputed metricId="review_partners" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {none ? (
            <p className="text-fg-muted">No review activity with other people in this range.</p>
          ) : (
            <div className="grid gap-6 md:grid-cols-2">
              <Column
                id="works-with-reviews"
                title="They review"
                partners={reviews}
                total={reviewsTotal}
                empty="No reviews of other people's PRs in this range."
                owner={owner}
                name={name}
                range={range}
                footer={
                  reviews.length > 0 ? (
                    <p className="text-xs">
                      <Link
                        href={personPath(owner, name, identity, { range, tab: 'reviews' })}
                        prefetch={false}
                      >
                        All reviews
                      </Link>
                    </p>
                  ) : null
                }
              />
              <Column
                id="works-with-reviewed-by"
                title="Reviewed by"
                partners={reviewedBy}
                total={reviewedByTotal}
                empty="Nobody reviewed their PRs in this range."
                owner={owner}
                name={name}
                range={range}
              />
            </div>
          )}
          <p className="text-xs text-fg-muted">
            Each pull request counts once per pair: a substantive review, or an approval without
            one. Bots are left out.
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
