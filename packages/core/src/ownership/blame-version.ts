import { sha256Hex } from '../util';

/**
 * Cache key of stored blame results (DATA_MODEL `blame_files`): a hash of the blame flags, the
 * sweep and classifier versions, the hash of HEAD's `.gitattributes` and the commits listed in
 * HEAD's `.git-blame-ignore-revs`. It deliberately does not hash the full sweep set, which grows
 * with every formatting commit and would discard every cached file; only the commits a project
 * itself asks to ignore change attribution for cached blobs.
 */
export function blameVersion(input: {
  flags: readonly string[];
  sweepVersion: number;
  classifierVersion: number;
  gitattributesHash: string;
  /** Commits of HEAD's `.git-blame-ignore-revs`, already filtered to valid shas. */
  headIgnoreRevs: ReadonlySet<string>;
}): string {
  const ignored = sha256Hex([...input.headIgnoreRevs].sort().join('\n'));
  return sha256Hex(
    JSON.stringify({
      flags: input.flags,
      sweepVersion: input.sweepVersion,
      classifierVersion: input.classifierVersion,
      gitattributesHash: input.gitattributesHash,
      ignored,
    }),
  );
}
