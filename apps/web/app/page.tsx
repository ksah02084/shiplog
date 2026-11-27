import Link from 'next/link';
import { AnalyzeForm } from '../components/data/analyze-form';
import { RepoLink } from '../components/data/entity-links';
import { Page } from '../components/layout/page';
import { listRecentRepos } from '../lib/data';
import { formatDate, formatNumber } from '../lib/format';
import { getLogger } from '../lib/logger';
import { repoPath } from '../lib/urls';

// Public repositories to try. Each opens the repository page, which offers to analyze it when no
// analysis exists yet; nothing is fetched from GitHub by visiting.
const EXAMPLES = [
  { owner: 'vercel', name: 'next.js' },
  { owner: 'facebook', name: 'react' },
  { owner: 'honojs', name: 'hono' },
];

const RECENT_LIMIT = 8;

async function loadRecent() {
  try {
    return await listRecentRepos(RECENT_LIMIT);
  } catch (error) {
    // The form still works without the list; log and show the page without it.
    getLogger().warn({ err: error }, 'recent repositories unavailable');
    return [];
  }
}

export default async function HomePage() {
  const recent = await loadRecent();

  return (
    <Page className="gap-10">
      <section className="flex flex-col gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Understand who built what.</h1>
        <p className="max-w-2xl text-fg-muted">
          Paste a public GitHub repository to see what each contributor shipped, backed by evidence
          from its history.
        </p>
        <AnalyzeForm />
        <p className="text-sm text-fg-muted">
          Try{' '}
          {EXAMPLES.map((example, index) => (
            <span key={`${example.owner}/${example.name}`}>
              {index > 0 ? ', ' : ''}
              <Link href={repoPath(example.owner, example.name)}>
                {example.owner}/{example.name}
              </Link>
            </span>
          ))}
        </p>
      </section>

      {recent.length > 0 ? (
        <section aria-labelledby="recent-heading" className="flex flex-col gap-3">
          <h2 id="recent-heading" className="text-sm font-semibold">
            Recently analyzed
          </h2>
          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full text-left">
              <thead className="border-b border-border text-fg-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Repository
                  </th>
                  <th
                    scope="col"
                    className="hidden px-4 py-2 text-right font-medium min-[480px]:table-cell"
                  >
                    Contributors
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-medium whitespace-nowrap">
                    Data as of
                  </th>
                </tr>
              </thead>
              <tbody>
                {recent.map((repo) => (
                  <tr
                    key={`${repo.owner}/${repo.name}`}
                    className="border-b border-border last:border-0"
                  >
                    <td className="px-4 py-2 whitespace-nowrap">
                      <RepoLink owner={repo.owner} name={repo.name} />
                    </td>
                    <td className="hidden px-4 py-2 text-right min-[480px]:table-cell">
                      {formatNumber(repo.contributors)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap text-fg-muted">
                      {formatDate(repo.asOf)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </Page>
  );
}
