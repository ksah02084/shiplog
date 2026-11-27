import type { RunInfo } from '@shiplog/db/read';
import { displayWarnings } from '../../lib/warnings';
import { WarningsBanner } from '../data/warnings-banner';
import { RefreshActiveNotice, RefreshFailedNotice } from './notices';

/**
 * What every repository page says about the state of its data (UI 3): a failed or running refresh
 * over the live run, and the run's warnings.
 */
export function RepoBanners({
  run,
  notice,
}: {
  run: Pick<RunInfo, 'warnings'>;
  notice: { kind: 'failed'; message: string } | { kind: 'active'; progressHref: string } | null;
}) {
  return (
    <>
      {notice?.kind === 'failed' ? <RefreshFailedNotice message={notice.message} /> : null}
      {notice?.kind === 'active' ? (
        <RefreshActiveNotice progressHref={notice.progressHref} />
      ) : null}
      <WarningsBanner warnings={displayWarnings(run.warnings)} />
    </>
  );
}
