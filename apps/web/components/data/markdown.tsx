import type { ComponentProps, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createIdAllocator, prepareMarkdown } from '../../lib/methodology';

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node.props as { children?: ReactNode }).children);
  }
  return '';
}

const isExternal = (href: string) => /^https?:\/\//i.test(href);
const isSafeLocal = (href: string) => href.startsWith('#') || href.startsWith('/');

/**
 * Renders markdown from our own docs (GFM tables included). Raw HTML in the source is not
 * rendered: react-markdown drops it, and no HTML plugin is installed.
 */
export function Markdown({ markdown }: { markdown: string }) {
  const { source, anchors } = prepareMarkdown(markdown);
  const allocate = createIdAllocator(anchors);
  const idFor = (children: ReactNode) => allocate(textOf(children).trim());

  const heading =
    (Tag: 'h1' | 'h2' | 'h3' | 'h4') =>
    ({ children }: ComponentProps<'h2'>) => <Tag id={idFor(children)}>{children}</Tag>;

  return (
    <div className="doc">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: heading('h1'),
          h2: heading('h2'),
          h3: heading('h3'),
          h4: heading('h4'),
          // Scrollable regions must be reachable by keyboard (WCAG 2.1.1).
          table: ({ children }) => (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so a keyboard user can scroll wide tables
            <div className="table-scroll" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
          pre: ({ children }) => (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so a keyboard user can scroll wide code blocks
            <pre tabIndex={0}>{children}</pre>
          ),
          a: ({ href, children }) => {
            if (href && isExternal(href)) {
              return (
                <a href={href} rel="noopener noreferrer">
                  {children}
                </a>
              );
            }
            // Relative links to other repository files do not resolve inside the app: plain text.
            return href && isSafeLocal(href) ? (
              <a href={href}>{children}</a>
            ) : (
              <span>{children}</span>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
