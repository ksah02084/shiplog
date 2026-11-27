import { PR_COMMITS_LIMIT, type PullRequestDetail } from '@shiplog/db/read';
import { formatInteger, shortSha } from '../../lib/format';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/** The commits that landed with the PR (UI 4.7): short SHA in monospace, linked to GitHub, and the subject line. */
export function PrCommits({
  owner,
  name,
  commits,
}: {
  owner: string;
  name: string;
  commits: PullRequestDetail['commits'];
}) {
  if (commits.total === 0) return null;
  return (
    <section aria-labelledby="commits-heading">
      <Card>
        <CardHeader>
          <CardTitle id="commits-heading">
            Landing commits
            <span className="ml-2 text-sm font-normal text-fg-muted">
              {formatInteger(commits.total)}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {commits.total > commits.rows.length ? (
            <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
              Showing the first {formatInteger(PR_COMMITS_LIMIT)} of {formatInteger(commits.total)}{' '}
              commits.
            </p>
          ) : null}
          <ul className="flex flex-col divide-y divide-border">
            {commits.rows.map((commit) => (
              <li
                key={commit.sha}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0"
              >
                <a
                  href={`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commit/${commit.sha}`}
                  rel="noopener noreferrer"
                  className="font-mono text-[0.92em]"
                >
                  {shortSha(commit.sha)}
                  <span className="sr-only"> on GitHub</span>
                </a>
                <span className="min-w-0 break-words">{commit.headline ?? '(no subject)'}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
