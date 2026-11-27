import type { DashboardCluster } from '@shiplog/db/read';
import { AreaLink, PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/** Repo-level feature clusters (UI 4.3 item 6); rendered only when the run has any. */
export function Clusters({
  owner,
  name,
  clusters,
  range,
}: {
  owner: string;
  name: string;
  clusters: readonly DashboardCluster[];
  range: string;
}) {
  if (clusters.length === 0) return null;
  return (
    <section aria-labelledby="clusters-heading">
      <Card>
        <CardHeader>
          <CardTitle id="clusters-heading">Feature clusters</CardTitle>
          <HowComputed metricId="feature_clusters" />
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 md:grid-cols-2">
            {clusters.map((cluster) => (
              <li
                key={cluster.id}
                className="flex flex-col gap-1 rounded-md border border-border p-3"
              >
                <p className="font-medium">{cluster.name}</p>
                <p className="text-xs text-fg-muted">
                  <AreaLink owner={owner} name={name} path={cluster.areaPath} range={range}>
                    {cluster.areaPath === '' ? '(root)' : cluster.areaPath}
                  </AreaLink>{' '}
                  · {cluster.prCount} {cluster.prCount === 1 ? 'PR' : 'PRs'}
                </p>
                {cluster.contributors.length > 0 ? (
                  <p className="flex flex-wrap gap-x-3 text-xs text-fg-muted [&>a]:inline-flex [&>a]:min-h-[24px] [&>a]:items-center">
                    {cluster.contributors.map((person) => (
                      <PersonLink
                        key={person.personId}
                        owner={owner}
                        name={name}
                        identity={person.identity}
                        range={range}
                      >
                        {person.displayName}
                      </PersonLink>
                    ))}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
