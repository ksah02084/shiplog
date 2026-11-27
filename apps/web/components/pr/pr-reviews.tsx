import { PR_REVIEWS_LIMIT, type PrReviewRow, type PullRequestDetail } from '@shiplog/db/read';
import { Check } from 'lucide-react';
import { formatDate, formatInteger } from '../../lib/format';
import { HowComputed } from '../data/how-computed';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { PrPersonLabel } from './pr-people';

const STATE_TEXT: Record<PrReviewRow['state'], string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  commented: 'Commented',
  dismissed: 'Dismissed',
  pending: 'Pending',
};

/**
 * Reviews (UI 4.7), oldest first: who, what they submitted, whether it is substantive (METRICS
 * 5.1), whether it was the PR's first response (5.3) and, for a bot or the author's own review,
 * that it is not counted.
 */
export function PrReviews({
  owner,
  name,
  reviews,
}: {
  owner: string;
  name: string;
  reviews: PullRequestDetail['reviews'];
}) {
  return (
    <section aria-labelledby="reviews-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="reviews-heading">
            Reviews
            <span className="ml-2 text-sm font-normal text-fg-muted">
              {formatInteger(reviews.total)}
            </span>
          </CardTitle>
          <div className="flex items-center gap-2">
            <HowComputed metricId="reviews_substantive" compact />
            <HowComputed metricId="first_responses" compact />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {reviews.rows.length === 0 ? (
            <p className="text-fg-muted">No reviews were submitted on this pull request.</p>
          ) : (
            <>
              {reviews.total > reviews.rows.length ? (
                <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
                  Showing the first {formatInteger(PR_REVIEWS_LIMIT)} of{' '}
                  {formatInteger(reviews.total)} reviews.
                </p>
              ) : null}
              <div className="relative overflow-x-auto" data-scroll-region>
                <table className="w-full min-w-[36rem] text-left [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
                  <caption className="sr-only">Reviews submitted on this pull request</caption>
                  <thead className="border-b border-border text-fg-muted">
                    <tr>
                      <th scope="col" className="font-medium">
                        Reviewer
                      </th>
                      <th scope="col" className="font-medium">
                        Review
                      </th>
                      <th scope="col" className="font-medium">
                        Marker
                      </th>
                      <th scope="col" className="font-medium">
                        Submitted
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviews.rows.map((review, index) => (
                      <tr
                        // The same reviewer can submit several reviews: the position keeps keys unique.
                        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
                        key={index}
                        className="border-b border-border last:border-0"
                      >
                        <th scope="row" className="font-normal">
                          {review.reviewer ? (
                            <PrPersonLabel owner={owner} name={name} person={review.reviewer} />
                          ) : (
                            <span className="text-fg-muted">Unknown reviewer</span>
                          )}
                        </th>
                        <td>{STATE_TEXT[review.state]}</td>
                        <td>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            {review.substantive ? (
                              <Badge variant="accent">
                                <Check className="size-3" aria-hidden="true" />
                                Substantive
                              </Badge>
                            ) : review.state === 'approved' ? (
                              <Badge>Approval only</Badge>
                            ) : (
                              <span className="text-fg-muted">—</span>
                            )}
                            {review.firstResponder ? <Badge>First response</Badge> : null}
                            {review.counted ? null : <Badge>Not counted</Badge>}
                          </span>
                        </td>
                        <td className="whitespace-nowrap tabular">
                          {formatDate(review.submittedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-fg-muted">
                A review is substantive when it asks for changes, has an inline comment or has a
                real comment. Reviews by bots and by the PR's own author are not counted.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
