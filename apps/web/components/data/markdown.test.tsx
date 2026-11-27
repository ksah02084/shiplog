import { readFile } from 'node:fs/promises';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { extractHeadings } from '../../lib/methodology';
import { Markdown } from './markdown';

describe('Markdown', () => {
  test('gives headings explicit and slug ids, and numbers duplicates', () => {
    const html = renderToStaticMarkup(
      <Markdown
        markdown={
          '## 3. Code metrics\n\n### 3.1 Commits <a id="commits"></a>\n\n## 3. Code metrics\n'
        }
      />,
    );
    expect(html).toContain('<h2 id="3-code-metrics">');
    expect(html).toContain('<h3 id="commits">3.1 Commits</h3>');
    expect(html).toContain('<h2 id="3-code-metrics-2">');
  });

  test('renders GFM tables inside a scroll wrapper', () => {
    const html = renderToStaticMarkup(<Markdown markdown={'| a | b |\n|---|---|\n| 1 | 2 |\n'} />);
    expect(html).toContain('<div class="table-scroll" tabindex="0"><table>');
  });

  test('never renders raw HTML as elements', () => {
    const html = renderToStaticMarkup(
      <Markdown
        markdown={'before <script>alert(1)</script> <img src=x onerror=alert(1)> after\n'}
      />,
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    // Shown as inert text, never as elements.
    expect(html).toContain('&lt;script&gt;');
  });

  test('keeps http and in-page links, and drops unsafe or repository-relative ones', () => {
    const html = renderToStaticMarkup(
      <Markdown
        markdown={
          '[ext](https://example.com) [anchor](#commits) [doc](ARCHITECTURE.md) [js](javascript:alert(1))\n'
        }
      />,
    );
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer">ext</a>');
    expect(html).toContain('<a href="#commits">anchor</a>');
    expect(html).toContain('<span>doc</span>');
    expect(html).not.toContain('javascript:');
  });

  test('the ids on the page are exactly the ids the table of contents links to', async () => {
    const markdown = await readFile('docs/METRICS.md', 'utf8');
    const html = renderToStaticMarkup(<Markdown markdown={markdown} />);
    const rendered = [...html.matchAll(/<h[1-4] id="([^"]+)"/g)].map((match) => match[1]);
    expect(rendered).toEqual(extractHeadings(markdown).map((heading) => heading.id));
  });
});
