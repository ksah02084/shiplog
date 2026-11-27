import Link from 'next/link';
import type { ReactNode } from 'react';
import { areaPath, personPath, prPath, repoPath } from '../../lib/urls';

// The only way to render entity names (UI 5): every name is a link, and links keep the viewer's
// `range`. Paths come from lib/urls.

interface RepoRef {
  owner: string;
  name: string;
}

interface WithRange {
  /** The current `range` query value; omit or pass `all` for the default. */
  range?: string | undefined;
}

export function RepoLink({
  owner,
  name,
  range,
  children,
}: RepoRef & WithRange & { children?: ReactNode }) {
  return (
    <Link href={repoPath(owner, name, { range })} prefetch={false}>
      {children ?? `${owner}/${name}`}
    </Link>
  );
}

/** `identity` is the GitHub login, or `~<personId>` for an unlinked person. */
export function PersonLink({
  owner,
  name,
  identity,
  range,
  children,
}: RepoRef & WithRange & { identity: string; children: ReactNode }) {
  return (
    <Link href={personPath(owner, name, identity, { range })} prefetch={false}>
      {children}
    </Link>
  );
}

/** `path` is the directory inside the repository; an empty path is the repository root. */
export function AreaLink({
  owner,
  name,
  path,
  range,
  children,
}: RepoRef & WithRange & { path: string; children?: ReactNode }) {
  return (
    <Link
      href={areaPath(owner, name, path, { range })}
      prefetch={false}
      className="font-mono text-[0.92em]"
    >
      {children ?? (path === '' ? '/' : path)}
    </Link>
  );
}

export function PrLink({
  owner,
  name,
  number,
  children,
}: RepoRef & { number: number; children?: ReactNode }) {
  return (
    <Link href={prPath(owner, name, number)} prefetch={false} className="font-mono text-[0.92em]">
      {children ?? `#${number}`}
    </Link>
  );
}
