import type { AreaDetail } from '@shiplog/db/read';
import { AREA_CHILDREN_LIMIT } from '@shiplog/db/read';
import { areaSortDir } from '../../lib/area-params';
import { formatInteger, formatShare } from '../../lib/format';
import { areaPath } from '../../lib/urls';
import { AreaLink, PersonLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { SortHeader } from '../data/sort-header';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

/**
 * Sub-areas (UI 4.6): the directories directly inside this one, sortable through the URL. Lines
 * are the directory's whole subtree; a module's top owner, share and bus factor are over its own
 * files, which the row says when they are fewer.
 */
export function ChildrenTable({
  owner,
  name,
  detail,
  range,
  metric,
}: {
  owner: string;
  name: string;
  detail: Pick<AreaDetail, 'area' | 'children'>;
  range: string;
  metric: string;
}) {
  const { children, area } = detail;
  if (children.total === 0) return null;
  const href = (key: string) => {
    const dir =
      children.sort.key === key && children.sort.dir === areaSortDir(key)
        ? flip(children.sort.dir)
        : areaSortDir(key);
    return `${areaPath(owner, name, area.path, { range, metric, sort: key, dir })}#sub-areas`;
  };
  const direction = (key: string) => (children.sort.key === key ? children.sort.dir : null);
  return (
    <section aria-labelledby="sub-areas-heading" id="sub-areas">
      <Card>
        <CardHeader>
          <CardTitle id="sub-areas-heading">
            Sub-areas
            <span className="ml-2 text-sm font-normal text-fg-muted">
              {formatInteger(children.total)}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {children.total > children.rows.length ? (
            <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
              Showing the first {formatInteger(AREA_CHILDREN_LIMIT)} of{' '}
              {formatInteger(children.total)} in the current order.
            </p>
          ) : null}
          <div className="relative overflow-x-auto" data-scroll-region>
            <table className="w-full min-w-[40rem] text-left [&_tbody_td]:px-2 [&_tbody_td]:py-2 [&_tbody_td]:text-right [&_tbody_td]:tabular [&_tbody_th]:px-2 [&_tbody_th]:py-2 [&_tbody_th]:text-left [&_tbody_th]:font-normal [&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr:last-child]:border-0">
              <caption className="sr-only">
                Directories inside {area.path || 'the repository'}
              </caption>
              <thead className="border-b border-border text-fg-muted">
                <tr>
                  <SortHeader
                    label="Area"
                    href={href('name')}
                    direction={direction('name')}
                    align="left"
                  />
                  <SortHeader
                    label="Files"
                    href={href('files')}
                    direction={direction('files')}
                    info={<HowComputed metricId="area_files" compact />}
                  />
                  <SortHeader
                    label="Lines"
                    href={href('lines')}
                    direction={direction('lines')}
                    info={<HowComputed metricId="ownership_lines" compact />}
                  />
                  <th scope="col" className="px-2 py-2 text-left font-medium">
                    Top owner
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    <span className="inline-flex flex-row-reverse items-center gap-1">
                      <HowComputed metricId="top_owner_share" compact />
                      Share
                    </span>
                  </th>
                  <SortHeader
                    label="Bus factor"
                    href={href('bus_factor')}
                    direction={direction('bus_factor')}
                    info={<HowComputed metricId="bus_factor" compact />}
                  />
                </tr>
              </thead>
              <tbody>
                {children.rows.map((row) => (
                  <tr key={row.path}>
                    <th scope="row" className="break-all">
                      <AreaLink owner={owner} name={name} path={row.path} range={range}>
                        {row.name}
                      </AreaLink>
                      {row.isModule ? (
                        <span className="ml-2 inline-block">
                          <Badge>module</Badge>
                        </span>
                      ) : null}
                    </th>
                    <td>{formatInteger(row.fileCount)}</td>
                    <td>
                      {formatInteger(row.ownershipLines)}
                      {row.moduleOwnershipLines !== null &&
                      row.moduleOwnershipLines !== row.ownershipLines ? (
                        <span className="block text-xs text-fg-muted">
                          {formatInteger(row.moduleOwnershipLines)} own
                        </span>
                      ) : null}
                    </td>
                    <td className="!text-left">
                      {row.topOwner ? (
                        <PersonLink
                          owner={owner}
                          name={name}
                          identity={row.topOwner.identity}
                          range={range}
                        >
                          {row.topOwner.displayName}
                        </PersonLink>
                      ) : (
                        <span className="text-fg-muted">—</span>
                      )}
                    </td>
                    <td>{row.topOwnerShare === null ? '—' : formatShare(row.topOwnerShare)}</td>
                    <td>{row.busFactor ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-fg-muted">
            Lines are the whole subtree. For a module the top owner, share and bus factor cover its
            own files only (nested modules left out), which the row shows as "own" when that is
            fewer. Plain directories have no bus factor. HEAD snapshot, whatever the date range.
          </p>
        </CardContent>
      </Card>
    </section>
  );
}

const flip = (dir: 'asc' | 'desc') => (dir === 'asc' ? 'desc' : 'asc');
