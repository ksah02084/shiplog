import type { PersonRef, PersonReviewsTab } from '@shiplog/db/read';
import { PERSON_TAB_LIMIT } from '@shiplog/db/read';
import { Check, MessageSquareText } from 'lucide-react';
import { formatDate, formatInteger } from '../../lib/format';
import { personSortDir } from '../../lib/person-params';
import { nextSortDir } from '../../lib/person-view';
import { personPath } from '../../lib/urls';
import { PersonLink, PrLink } from '../data/entity-links';
import { SortHeader } from '../data/sort-header';

/**
 * The PRs the person reviewed (UI 4.5 `tab=reviews`): PR, author, whether the review was
 * substantive or an approval only, whether they responded first, and the date. Only reviews of
 * other people's PRs that METRICS 5.1 counts are listed; a PR with only a short comment is not.
 */
export function ReviewsTab({
  owner,
  name,
  person,
  tab,
  range,
}: {
  owner: string;
  name: string;
  person: PersonRef;
  tab: PersonReviewsTab;
  range: string;
}) {
  const href = (key: string) =>
    personPath(owner, name, person.identity, {
      range,
      tab: 'reviews',
      sort: key,
      dir: nextSortDir(tab.sort, key, personSortDir),
    });
  const header = (key: string, label: string) => (
    <SortHeader
      label={label}
      href={href(key)}
      direction={tab.sort.key === key ? tab.sort.dir : null}
      align="left"
    />
  );
  const substantive = tab.rows.filter((row) => row.marker === 'substantive').length;
  return (
    <section aria-labelledby="reviews-tab-heading" className="flex flex-col gap-3">
      <h2 id="reviews-tab-heading" className="text-base font-semibold">
        Reviews
        <span className="ml-2 text-sm font-normal text-fg-muted">
          {formatInteger(tab.total)} pull requests of other people
          {tab.rows.length === tab.total
            ? `: ${formatInteger(substantive)} substantive, ${formatInteger(tab.total - substantive)} approval only`
            : ''}
        </span>
      </h2>
      {tab.total > tab.rows.length ? (
        <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
          Showing the first {formatInteger(PERSON_TAB_LIMIT)} of {formatInteger(tab.total)} in the
          current order. Sort by another column or narrow the date range to see the others.
        </p>
      ) : null}
      <div className="rounded-lg border border-border bg-surface p-2">
        <div className="relative overflow-x-auto" data-scroll-region>
          <table className="w-full min-w-[40rem] text-left [&_tbody_td]:px-3 [&_tbody_td]:py-2 [&_tbody_td]:align-top [&_tbody_th]:px-3 [&_tbody_th]:py-2 [&_tbody_th]:text-left [&_tbody_th]:font-normal [&_tbody_th]:align-top [&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr:last-child]:border-0">
            <caption className="sr-only">Pull requests reviewed by {person.displayName}</caption>
            <thead className="border-b border-border text-fg-muted">
              <tr>
                {header('number', 'PR')}
                <th scope="col" className="px-2 py-2 text-left font-medium">
                  Title
                </th>
                {header('author', 'Author')}
                <th scope="col" className="px-2 py-2 text-left font-medium">
                  Review
                </th>
                <th scope="col" className="px-2 py-2 text-left font-medium">
                  First response
                </th>
                {header('date', 'Reviewed')}
              </tr>
            </thead>
            <tbody>
              {tab.rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-fg-muted">
                    No reviews in this range.
                  </td>
                </tr>
              ) : (
                tab.rows.map((review) => (
                  <tr key={review.number}>
                    <th scope="row" className="whitespace-nowrap">
                      <PrLink owner={owner} name={name} number={review.number} />
                    </th>
                    <td className="max-w-md break-words">{review.title}</td>
                    <td>
                      {review.author ? (
                        review.author.linked ? (
                          <PersonLink
                            owner={owner}
                            name={name}
                            identity={review.author.identity}
                            range={range}
                          >
                            {review.author.displayName}
                          </PersonLink>
                        ) : (
                          review.author.displayName
                        )
                      ) : (
                        <span className="text-fg-muted">Unknown</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        {review.marker === 'substantive' ? (
                          <MessageSquareText className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Check className="size-3.5" aria-hidden="true" />
                        )}
                        {review.marker === 'substantive' ? 'Substantive' : 'Approval only'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap">
                      {review.firstResponder ? 'Yes' : <span className="text-fg-muted">No</span>}
                    </td>
                    <td className="whitespace-nowrap tabular">{formatDate(review.reviewedAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
