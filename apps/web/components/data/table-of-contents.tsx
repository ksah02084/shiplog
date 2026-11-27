import type { HeadingEntry } from '../../lib/methodology';

/**
 * "On this page" list for the methodology page, built from its headings (levels 2 and 3). Sticky
 * beside the text on wide screens, hidden below that, where the document is read top to bottom.
 */
export function TableOfContents({ headings }: { headings: readonly HeadingEntry[] }) {
  const entries = headings.filter((heading) => heading.level === 2 || heading.level === 3);
  return (
    <nav
      aria-label="On this page"
      className="sticky top-6 hidden max-h-[calc(100vh-3rem)] overflow-y-auto text-sm lg:block"
    >
      <p className="mb-2 font-semibold">On this page</p>
      <ul className="flex flex-col">
        {entries.map((heading) => (
          <li key={heading.id} className={heading.level === 3 ? 'pl-3' : undefined}>
            <a
              href={`#${heading.id}`}
              // Rows are at least 24px tall (WCAG 2.2 target size).
              className={`block py-1 ${heading.level === 3 ? 'text-fg-muted' : 'font-medium'}`}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
