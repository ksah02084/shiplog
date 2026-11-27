import type { PullRequestDetail } from '@shiplog/db/read';
import { formatWeight } from '../../lib/format';
import { HowComputed } from '../data/how-computed';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/**
 * Issues the PR links (UI 4.7): the number (an external link), the title, the engagement weight
 * (METRICS 4.4) and whether the issue counts as closed by this PR. Issue titles are user text and
 * render as text.
 */
export function PrIssues({
  owner,
  name,
  issues,
}: {
  owner: string;
  name: string;
  issues: PullRequestDetail['issues'];
}) {
  if (issues.length === 0) return null;
  return (
    <section aria-labelledby="issues-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="issues-heading">Linked issues</CardTitle>
          <HowComputed metricId="issues_closed_weighted" />
        </CardHeader>
        <CardContent>
          <div className="relative overflow-x-auto" data-scroll-region>
            <table className="w-full min-w-[30rem] text-left [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
              <caption className="sr-only">Issues linked from this pull request</caption>
              <thead className="border-b border-border text-fg-muted">
                <tr>
                  <th scope="col" className="font-medium">
                    Issue
                  </th>
                  <th scope="col" className="font-medium">
                    Title
                  </th>
                  <th scope="col" className="text-right font-medium">
                    Weight
                  </th>
                  <th scope="col" className="font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {issues.map((issue) => (
                  <tr key={issue.number} className="border-b border-border last:border-0">
                    <th scope="row" className="font-mono text-[0.92em] font-normal">
                      <a
                        href={`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${issue.number}`}
                        rel="noopener noreferrer"
                      >
                        #{issue.number}
                        <span className="sr-only"> on GitHub</span>
                      </a>
                    </th>
                    <td className="break-words">
                      {issue.title ?? <span className="text-fg-muted">Not available</span>}
                    </td>
                    <td className="text-right tabular">
                      {issue.weight === null ? '—' : formatWeight(issue.weight)}
                    </td>
                    <td>
                      {issue.counted ? (
                        <Badge variant="accent">Closed by this PR</Badge>
                      ) : issue.state === 'open' ? (
                        <Badge>Open, not counted</Badge>
                      ) : issue.state === 'closed' ? (
                        <Badge>Closed, not counted</Badge>
                      ) : (
                        <Badge>Unavailable</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-fg-muted">
            An issue counts for the credited authors when it was closed (not as not planned) no
            earlier than a day before the merge. Weight is 1 plus the log of its engagement, at most
            5.
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
