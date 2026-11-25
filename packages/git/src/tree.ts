import { AppError } from '@shiplog/core';
import { type GitOptions, streamOptions } from './options';
import { decodePath } from './path-encoding';
import type { GitRunner } from './run-git';
import { splitBytes } from './stream';

export interface TreeEntry {
  path: string;
  blobSha: string;
  size: number;
  /** `'escaped'` when the raw path is not valid UTF-8 and `path` is its C-quoted form. */
  pathEncoding?: 'escaped';
}

// `<mode> SP <type> SP <sha> SP <size, right-aligned> TAB <path>`
const META_RE = /^\d{6} (\w+) ([0-9a-f]{40,64}) +(\d+|-)$/;
const TAB = 0x09;

/** Streams every file (blob) in the tree of `sha`, recursively. Submodule entries are skipped. */
export async function* lsTree(
  git: GitRunner,
  repoDir: string,
  sha: string,
  opts: GitOptions,
): AsyncGenerator<TreeEntry> {
  const args = ['ls-tree', '-r', '-z', '--long', '--end-of-options', sha];
  for await (const token of splitBytes(
    git.run(args, { ...streamOptions(opts), cwd: repoDir }),
    0x00,
  )) {
    const tab = token.indexOf(TAB);
    const meta = tab === -1 ? null : META_RE.exec(token.toString('latin1', 0, tab));
    if (!meta) throw new AppError('GIT_PARSE_ERROR', 'git ls-tree parse error: malformed entry');
    const [, type, blobSha, size] = meta as unknown as [string, string, string, string];
    if (type !== 'blob') continue;
    const { path, isEscaped } = decodePath(token.subarray(tab + 1));
    yield {
      path,
      blobSha,
      size: Number(size),
      ...(isEscaped ? { pathEncoding: 'escaped' as const } : {}),
    };
  }
}
