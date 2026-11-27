// docs/METRICS.md is the single source of the methodology (METRICS and the in-app drawers use the
// same anchors). The page renders it with react-markdown; raw HTML is never rendered, so the
// explicit anchors METRICS.md declares as `<a id="x"></a>` are lifted out of the headings here.

const ANCHORED_HEADING = /^(#{1,6})\s+(.*?)\s*<a id="([a-z0-9-]+)"><\/a>\s*$/gm;

export interface PreparedMarkdown {
  /** The markdown with the inline anchor tags removed. */
  source: string;
  /** Explicit anchor id by heading text. */
  anchors: ReadonlyMap<string, string>;
}

/** Strips `<a id="..."></a>` from headings and returns the ids they declared. */
export function prepareMarkdown(markdown: string): PreparedMarkdown {
  const anchors = new Map<string, string>();
  const source = markdown.replace(
    ANCHORED_HEADING,
    (_match, hashes: string, text: string, id: string) => {
      anchors.set(text, id);
      return `${hashes} ${text}`;
    },
  );
  return { source, anchors };
}

/** GitHub-style heading slug: lowercase, punctuation dropped, spaces to hyphens. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Hands out heading ids: the explicit anchor when a heading declares one, else its slug, with
 * `-2`, `-3`... for repeats. The page and its table of contents both use it, in document order.
 */
export function createIdAllocator(anchors: ReadonlyMap<string, string>): (text: string) => string {
  const used = new Set<string>();
  return (text) => {
    const base = anchors.get(text) ?? slugify(text);
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
}

export interface HeadingEntry {
  level: number;
  text: string;
  id: string;
}

/** Headings of the document in order with the ids the rendered page gives them (fences skipped). */
export function extractHeadings(markdown: string): HeadingEntry[] {
  const { source, anchors } = prepareMarkdown(markdown);
  const allocate = createIdAllocator(anchors);
  const headings: HeadingEntry[] = [];
  let isFenced = false;
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) isFenced = !isFenced;
    const match = isFenced ? null : /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match?.[1] && match[2] !== undefined) {
      headings.push({ level: match[1].length, text: match[2], id: allocate(match[2]) });
    }
  }
  return headings;
}

/** Anchor ids the rendered page contains; used by the test that every registry anchor exists. */
export function headingIds(markdown: string): string[] {
  return extractHeadings(markdown).map((heading) => heading.id);
}
