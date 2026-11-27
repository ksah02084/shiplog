import 'server-only';
import { notFound, permanentRedirect } from 'next/navigation';
import { areaViewQuery, parseAreaView } from './area-params';
import { getAreaDetail, hasArea, hasPullRequest } from './data';
import {
  areaPathOf,
  canonicalAreaPathname,
  pathnameOf,
  prNumberOf,
  queryOf,
} from './route-address';

// Area and pull request addresses are validated by the repository layout, above every
// `loading.tsx`, so an unknown directory or PR number is a real 404 and a non-canonical number a
// real 308 (see `guardPersonAddress`, which does the same for people).

/**
 * The directory checks of an area address, before anything streams: 404 for a directory the live
 * run does not have, a 308 to the canonical spelling of the path (`apps%2Fweb` is `apps/web`), and
 * a 308 for a `page` past the end of the PR list to the last page (or to no `page` at all when
 * there is one page), so one list has one URL.
 */
export async function guardAreaAddress(requested: string | null, runId: string): Promise<void> {
  const path = areaPathOf(requested);
  if (path === null || requested === null) return;
  if (!(await hasArea(runId, path))) notFound();
  const canonical = canonicalAreaPathname(requested);
  if (canonical !== null && canonical !== pathnameOf(requested)) {
    permanentRedirect(`${canonical}${queryOf(requested)}`);
  }
  const query = Object.fromEntries(new URLSearchParams(queryOf(requested)));
  const { view } = parseAreaView(query);
  if (view.page > 1 && canonical !== null) {
    const detail = await getAreaDetail({
      runId,
      path,
      range: view.range,
      metric: view.metric,
      sort: view.sort ?? undefined,
      dir: view.dir ?? undefined,
      page: view.page,
    });
    if (detail && detail.prs.page < view.page) {
      permanentRedirect(`${canonical}${areaViewQuery({ ...view, page: detail.prs.page })}`);
    }
  }
}

/**
 * 404 for a PR number the live run does not contain (or that is not a number), and a 308 to the
 * plain form for `007` or a number with a sign.
 */
export async function guardPrAddress(requested: string | null, runId: string): Promise<void> {
  const text = prNumberOf(requested);
  if (text === null || requested === null) return;
  if (!/^[0-9]{1,9}$/.test(text)) notFound();
  const number = Number(text);
  if (!(await hasPullRequest(runId, number))) notFound();
  if (String(number) !== text) {
    permanentRedirect(requested.replace(/\/prs\/[^/?#]+/, `/prs/${number}`));
  }
}
