import Link from 'next/link';
import { repoPath } from '../../lib/urls';

interface ReplacedNoticeProps {
  owner: string;
  name: string;
  /** A newer run is known and the page is moving to it. */
  isFollowing?: boolean;
}

/**
 * A run that another run took over (`superseded`). Neutral wording: nothing failed and nothing
 * finished here. When the replacing run is known the page follows it; otherwise it points at the
 * repository.
 */
export function ReplacedNotice({ owner, name, isFollowing = false }: ReplacedNoticeProps) {
  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">
        <span className="font-mono text-[0.9em]">
          {owner}/{name}
        </span>
      </h1>
      <p role="status" className="font-medium">
        This analysis was replaced.
      </p>
      <p className="text-fg-muted">
        {isFollowing
          ? 'Opening the newer analysis\u2026'
          : 'A newer analysis of this repository took its place.'}
      </p>
      <Link href={repoPath(owner, name)}>
        Go to {owner}/{name}
      </Link>
    </div>
  );
}
