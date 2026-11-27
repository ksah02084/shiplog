import type { Metadata } from 'next';
import { Markdown } from '../../components/data/markdown';
import { TableOfContents } from '../../components/data/table-of-contents';
import { Page } from '../../components/layout/page';
import { extractHeadings } from '../../lib/methodology';
import { METHODOLOGY_MARKDOWN } from '../../lib/methodology-source';

export const metadata: Metadata = {
  title: 'Methodology',
  description: 'How every ShipLog metric is defined and computed.',
};

export default function MethodologyPage() {
  const headings = extractHeadings(METHODOLOGY_MARKDOWN);
  return (
    <Page>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,48rem)_16rem] lg:justify-between">
        <article>
          <Markdown markdown={METHODOLOGY_MARKDOWN} />
        </article>
        <aside>
          <TableOfContents headings={headings} />
        </aside>
      </div>
    </Page>
  );
}
