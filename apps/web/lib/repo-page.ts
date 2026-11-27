import 'server-only';
import type { RepoRef, RunStatus } from '@shiplog/db/read';
import { toRunStatusResponse } from './run-status';
import { analyzingPath, repoPath } from './urls';

/** What a repository page should do for the requested name (UI 3, "Common behavior"). */
export type RepoPageDecision =
  /** Unknown repository: offer to analyze it. */
  | { kind: 'not_analyzed' }
  /** Go somewhere else: the canonical name of a renamed repository, or the progress page. */
  | { kind: 'redirect'; to: string }
  /** The run that was asked for was replaced by another one. */
  | { kind: 'replaced'; owner: string; name: string }
  /** The only run failed and there is no earlier live data. */
  | { kind: 'failed'; owner: string; name: string; message: string }
  /** Render the live run, with an optional notice about the latest, different run. */
  | {
      kind: 'live';
      repo: RepoRef;
      runId: string;
      notice: { kind: 'failed'; message: string } | { kind: 'active'; progressHref: string } | null;
    };

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isActive = (run: RunStatus) => run.status === 'queued' || run.status === 'running';

/**
 * Decides what to render for a repository address from the repository (through `repo_names`,
 * which keeps every name it has carried) and the newest run requested for that name. Pure, so the
 * cases are unit-tested:
 * - nothing known: not analyzed yet; a name that is not the canonical one: redirect;
 * - no live data yet: an active run goes to the progress page, a failed one shows its error;
 * - live data: it is shown even when the newest run is still running (a refresh) or failed, with a
 *   notice saying so, so a failed refresh never hides a good earlier analysis.
 */
export function decideRepoPage(input: {
  target: { owner: string; name: string };
  repo: RepoRef | null;
  latest: RunStatus | null;
}): RepoPageDecision {
  const { target, repo, latest } = input;
  const owner = repo?.owner ?? latest?.repo?.owner ?? target.owner;
  const name = repo?.name ?? latest?.repo?.name ?? target.name;

  if (repo && !(sameName(owner, target.owner) && sameName(name, target.name))) {
    return { kind: 'redirect', to: repoPath(owner, name) };
  }

  if (repo?.liveRunId == null) {
    if (!latest) return { kind: 'not_analyzed' };
    if (isActive(latest)) return { kind: 'redirect', to: analyzingPath(owner, name, latest.id) };
    if (latest.status === 'superseded') {
      return latest.duplicateOfRunId
        ? { kind: 'redirect', to: analyzingPath(owner, name, latest.duplicateOfRunId) }
        : { kind: 'replaced', owner, name };
    }
    if (latest.status === 'failed') {
      const message = toRunStatusResponse(latest).error?.message ?? '';
      return { kind: 'failed', owner, name, message };
    }
    return { kind: 'not_analyzed' };
  }

  const live = { kind: 'live', repo, runId: repo.liveRunId } as const;
  if (latest && latest.id !== repo.liveRunId) {
    if (latest.status === 'failed') {
      return {
        ...live,
        notice: { kind: 'failed', message: toRunStatusResponse(latest).error?.message ?? '' },
      };
    }
    if (isActive(latest)) {
      return {
        ...live,
        notice: { kind: 'active', progressHref: analyzingPath(owner, name, latest.id) },
      };
    }
  }
  return { ...live, notice: null };
}
