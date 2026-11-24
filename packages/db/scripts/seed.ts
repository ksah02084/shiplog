import { closeDb, createDb } from '../src/client';
import { DEMO_NAME, DEMO_OWNER, seedDemo } from '../src/testing/seed';
import { LARGE_NAME, LARGE_OWNER, seedLarge } from '../src/testing/seed-large';

// Loads the deterministic demo dataset into DATABASE_URL (run `pnpm db:migrate` first):
//
//   pnpm db:seed
//
// Replaces `demo/shiplog-demo` and leaves other data alone. With `--large` it instead loads the
// large synthetic repository (`demo/shiplog-large`) used for query-performance checks.

// biome-ignore lint/style/noProcessEnv: standalone script entry point, not application code
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required; copy .env.example to .env');

const db = createDb(url, { max: 1 });
try {
  if (process.argv.includes('--large')) {
    const large = await seedLarge(db);
    process.stdout.write(
      `seeded ${LARGE_OWNER}/${LARGE_NAME}: ${large.people} people, ${large.weeks} weeks, ${large.prs} PRs\n`,
    );
  } else {
    const seeded = await seedDemo(db);
    process.stdout.write(
      `seeded ${DEMO_OWNER}/${DEMO_NAME}: ${seeded.personIds.length} people, runs ${seeded.previousRunId} and ${seeded.currentRunId}\n`,
    );
  }
} finally {
  await closeDb(db);
}
