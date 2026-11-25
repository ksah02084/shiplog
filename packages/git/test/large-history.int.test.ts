import { afterAll, beforeAll, expect, it } from 'vitest';
import { type GitRunner, logCommits } from '../src';
import { createLargeHistory, type LargeHistory } from '../src/testing';
import { newRunner, opts } from './helpers/git';

const COMMITS = 20_000;
const RSS_LIMIT_BYTES = 200 * 1024 * 1024;
const RSS_GROWTH_LIMIT_BYTES = 100 * 1024 * 1024;
const BASE_TIME = 1_704_099_600_000; // 2024-01-01T09:00:00Z, one minute per commit

let history: LargeHistory;

beforeAll(async () => {
  history = await createLargeHistory(COMMITS);
}, 120_000);

afterAll(async () => {
  await history?.dispose();
});

/** Wraps a runner to record whether git's stdout had already ended at a given moment. */
function trackEnd(base: GitRunner): { git: GitRunner; hasEnded: () => boolean } {
  let ended = false;
  const git: GitRunner = {
    runToString: (args, o) => base.runToString(args, o),
    async *run(args, o) {
      for await (const chunk of base.run(args, o)) yield chunk;
      ended = true;
    },
  };
  return { git, hasEnded: () => ended };
}

function expectedCommit(i: number) {
  return {
    subject: `commit ${i}`,
    authorName: 'Bulk',
    authorEmail: 'bulk@example.com',
    committerName: 'Bulk',
    authoredAt: new Date(BASE_TIME + i * 60_000),
    committedAt: new Date(BASE_TIME + i * 60_000),
    coAuthorTrailers: [],
    files: [
      { path: `docs/note-${i % 7}.md`, oldPath: null, additions: 1, deletions: i < 7 ? 0 : 1 },
      { path: `src/file-${i % 50}.ts`, oldPath: null, additions: 1, deletions: i < 50 ? 0 : 1 },
    ],
  };
}

it('streams a 20k-commit history, yielding the first commit before git exits, under 200 MB RSS', async () => {
  const { git, hasEnded } = trackEnd(newRunner());
  const baseline = process.memoryUsage.rss();
  let peak = baseline;
  let count = 0;
  let files = 0;
  let first: unknown;
  let last: unknown;
  let firstSeenWhileRunning: boolean | undefined;

  for await (const commit of logCommits(git, history.dir, { range: 'HEAD' }, opts)) {
    if (count === 0) {
      first = commit;
      firstSeenWhileRunning = !hasEnded();
    }
    last = commit;
    count++;
    files += commit.files.length;
    if (count % 250 === 0) peak = Math.max(peak, process.memoryUsage.rss());
  }

  expect(count).toBe(COMMITS);
  expect(files).toBe(COMMITS * 2);
  expect(firstSeenWhileRunning).toBe(true);
  // Newest first: commit 19999 has a first-parent chain down to the root, commit 0.
  expect(first).toMatchObject(expectedCommit(COMMITS - 1));
  expect((first as { parents: string[] }).parents).toHaveLength(1);
  expect(last).toMatchObject(expectedCommit(0));
  expect((last as { parents: string[] }).parents).toEqual([]);
  expect(peak).toBeLessThan(RSS_LIMIT_BYTES);
  // Streaming keeps growth tiny; buffering 20k commits and 40k file changes would not.
  expect(peak - baseline).toBeLessThan(RSS_GROWTH_LIMIT_BYTES);
}, 120_000);
