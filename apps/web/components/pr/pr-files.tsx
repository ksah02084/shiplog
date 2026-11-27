import { OUTLIER_LINE_THRESHOLD } from '@shiplog/core';
import { PR_FILES_LIMIT, type PrExclusionReason, type PullRequestDetail } from '@shiplog/db/read';
import { Check, MinusCircle } from 'lucide-react';
import { formatInteger } from '../../lib/format';
import { classificationDiffers } from '../../lib/pr-view';
import { AreaLink } from '../data/entity-links';
import { HowComputed } from '../data/how-computed';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

const REASON_TEXT: Record<PrExclusionReason, string> = {
  generated: 'generated',
  vendored: 'vendored',
  lockfile: 'lockfile',
  binary: 'binary',
  outlier: `outlier (over ${formatInteger(OUTLIER_LINE_THRESHOLD)} lines)`,
};

/**
 * The PR's files (UI 4.7): path in monospace linked to its area, the file's class, additions and
 * deletions, and whether the lines count: counted, or excluded with the reason (METRICS 3.3). The
 * biggest changes come first and the list is cut at `PR_FILES_LIMIT`, which it says.
 */
export function PrFiles({
  owner,
  name,
  files,
  linesEffective,
}: {
  owner: string;
  name: string;
  files: PullRequestDetail['files'];
  linesEffective: number;
}) {
  const excluded = Object.entries(files.excludedByReason) as [PrExclusionReason, number][];
  return (
    <section aria-labelledby="files-heading">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle id="files-heading">
            Files
            <span className="ml-2 text-sm font-normal text-fg-muted">
              {formatInteger(files.total)}
            </span>
          </CardTitle>
          <HowComputed metricId="lines_excluded" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {files.total === 0 ? (
            <p className="text-fg-muted">No files were recorded for this pull request.</p>
          ) : (
            <>
              <p className="text-sm text-fg-muted">
                {formatInteger(files.countedTotal)} counted
                {files.excludedTotal > 0
                  ? `, ${formatInteger(files.excludedTotal)} excluded (${excluded
                      .map(([reason, count]) => `${count} ${reason}`)
                      .join(', ')})`
                  : ''}
                .
              </p>
              {files.total > files.rows.length ? (
                <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
                  Showing the {formatInteger(PR_FILES_LIMIT)} biggest changes of{' '}
                  {formatInteger(files.total)} files.
                </p>
              ) : null}
              <p className="text-xs text-fg-muted">
                A file that still exists is classified as at HEAD; one that was moved or deleted by
                its name alone. Excluded files are left out of the changed-lines figure.
              </p>
              {classificationDiffers(files.countedLines, linesEffective) ? (
                <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
                  The files below are classified as the code is now, so their counted lines (
                  {formatInteger(files.countedLines)}) differ from the{' '}
                  {formatInteger(linesEffective)} lines the analysis counted for this pull request.
                </p>
              ) : null}
              <div className="relative overflow-x-auto" data-scroll-region>
                <table className="w-full min-w-[40rem] text-left [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
                  <caption className="sr-only">Files changed by this pull request</caption>
                  <thead className="border-b border-border text-fg-muted">
                    <tr>
                      <th scope="col" className="font-medium">
                        File
                      </th>
                      <th scope="col" className="font-medium">
                        Area
                      </th>
                      <th scope="col" className="font-medium">
                        Class
                      </th>
                      <th scope="col" className="text-right font-medium">
                        Lines
                      </th>
                      <th scope="col" className="font-medium">
                        Counted
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.rows.map((file) => (
                      <tr key={file.path} className="border-b border-border last:border-0">
                        <th scope="row" className="font-mono text-[0.92em] font-normal break-all">
                          {file.path}
                        </th>
                        <td className="break-all">
                          <AreaLink owner={owner} name={name} path={file.area.path}>
                            {file.area.path === '' ? '(root)' : file.area.path}
                          </AreaLink>
                        </td>
                        <td>{file.fileClass}</td>
                        <td className="text-right whitespace-nowrap tabular">
                          <span title={`${formatInteger(file.additions)} lines added`}>
                            +{formatInteger(file.additions)}
                          </span>{' '}
                          <span title={`${formatInteger(file.deletions)} lines removed`}>
                            −{formatInteger(file.deletions)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          {file.excludedReason === null ? (
                            <span className="inline-flex items-center gap-1">
                              <Check className="size-3.5 text-fg-muted" aria-hidden="true" />
                              Counted
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-fg-muted">
                              <MinusCircle className="size-3.5" aria-hidden="true" />
                              Excluded: {REASON_TEXT[file.excludedReason]}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
