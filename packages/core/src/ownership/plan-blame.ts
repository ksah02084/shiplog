import { getOrCreate, sha256Hex } from '../util';

/** A file that could be blamed: source or test with lines at HEAD (METRICS §2.5). */
export interface BlameCandidate {
  path: string;
  lines: number;
  /** Area id of the module the file belongs to. */
  moduleId: number;
}

export interface BlameCaps {
  /** `BLAME_MAX_FILES` */
  maxFiles: number;
  /** `BLAME_MAX_LINES` */
  maxLines: number;
}

export interface BlamePlan {
  method: 'full' | 'sampled';
  /** Files to blame, in the order they were chosen. */
  files: BlameCandidate[];
}

const TOP_K_SHARE = 0.5;

/**
 * Chooses the files to blame (METRICS §3.4, ARCHITECTURE §11). Within the caps every file is
 * blamed (`full`). Over them (`sampled`), the largest files are taken first until half of the
 * budget is used; the rest is a stratified sample: modules take turns, the least covered module
 * (by lines) first, each contributing its files in an order derived from `seed` and the path, so
 * the same seed always gives the same plan. Files that do not fit the remaining budget are skipped.
 */
export function planBlame(
  files: readonly BlameCandidate[],
  caps: BlameCaps,
  seed: string,
): BlamePlan {
  const totalLines = files.reduce((sum, file) => sum + file.lines, 0);
  if (files.length <= caps.maxFiles && totalLines <= caps.maxLines) {
    return { method: 'full', files: [...files] };
  }
  const chosen = new Set<BlameCandidate>();
  const used = { files: 0, lines: 0 };
  const take = (file: BlameCandidate): void => {
    chosen.add(file);
    used.files += 1;
    used.lines += file.lines;
  };
  const fits = (file: BlameCandidate, fileLimit: number, lineLimit: number): boolean =>
    used.files < fileLimit && used.lines + file.lines <= lineLimit;

  const bySize = [...files].sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1));
  const topFiles = Math.ceil(caps.maxFiles * TOP_K_SHARE);
  const topLines = caps.maxLines * TOP_K_SHARE;
  for (const file of bySize) {
    if (used.files >= topFiles) break;
    if (fits(file, topFiles, topLines)) take(file);
  }
  sampleModules(files, chosen, { caps, seed, used, take, fits });
  return { method: 'sampled', files: [...chosen] };
}

interface Stratum {
  moduleId: number;
  lines: number;
  blamed: number;
  /** Remaining files, next one last. */
  queue: BlameCandidate[];
}

function sampleModules(
  files: readonly BlameCandidate[],
  chosen: ReadonlySet<BlameCandidate>,
  ctx: {
    caps: BlameCaps;
    seed: string;
    used: { files: number; lines: number };
    take(file: BlameCandidate): void;
    fits(file: BlameCandidate, fileLimit: number, lineLimit: number): boolean;
  },
): void {
  const strata = new Map<number, Stratum>();
  for (const file of files) {
    const stratum = getOrCreate(strata, file.moduleId, () => ({
      moduleId: file.moduleId,
      lines: 0,
      blamed: 0,
      queue: [],
    }));
    stratum.lines += file.lines;
    if (chosen.has(file)) stratum.blamed += file.lines;
    else stratum.queue.push(file);
  }
  const order = new Map(
    files.map((file) => [file, sha256Hex(`${ctx.seed}\0${file.path}`)] as const),
  );
  const active = [...strata.values()].filter((stratum) => stratum.queue.length > 0);
  for (const stratum of active) {
    // Descending, so `pop()` yields the smallest hash first.
    stratum.queue.sort((a, b) => ((order.get(a) as string) < (order.get(b) as string) ? 1 : -1));
  }
  const fraction = (s: Stratum): number => (s.lines > 0 ? s.blamed / s.lines : 1);
  while (active.length > 0 && ctx.used.files < ctx.caps.maxFiles) {
    let best = 0;
    for (const [index, stratum] of active.entries()) {
      const current = active[best] as Stratum;
      const diff = fraction(stratum) - fraction(current);
      if (diff < 0 || (diff === 0 && stratum.moduleId < current.moduleId)) best = index;
    }
    const stratum = active[best] as Stratum;
    const next = stratum.queue.pop();
    if (next && ctx.fits(next, ctx.caps.maxFiles, ctx.caps.maxLines)) {
      ctx.take(next);
      stratum.blamed += next.lines;
    }
    if (stratum.queue.length === 0) active.splice(best, 1);
  }
}
