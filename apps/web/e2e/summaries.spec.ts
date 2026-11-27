import { expect } from '@playwright/test';
import { areaPath, personPath, prPath, repoPath } from '../lib/urls';
import { closeDb, openDb, test } from './support';

// Generated summaries (ROADMAP Task 14): hostile generated text renders as plain text, and a
// deployment without a summary provider shows no generated content and no errors. Both tests
// change the shared seed and put it back.

const O = 'demo';
const N = 'shiplog-demo';
const ADA = personPath(O, N, 'ada-l');
const db = openDb();
const sqlText = (value: unknown): string => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

test.afterAll(async () => {
  await closeDb(db);
});

async function currentRunId(): Promise<string> {
  const rows = await db.$client.unsafe<{ id: string }[]>(
    `SELECT current_run_id AS id FROM repos WHERE owner = '${O}' AND name = '${N}'`,
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('no current run');
  return id;
}

/** A merged PR of the run with a summary, and the text it should keep for the other tests. */
async function summarizedPr(): Promise<number> {
  const rows = await db.$client.unsafe<{ n: number }[]>(`
    SELECT s.pr_number::int AS n FROM pr_summaries s JOIN repos r ON r.id = s.repo_id
    WHERE r.owner = '${O}' AND r.name = '${N}' AND s.status = 'ok' ORDER BY s.pr_number LIMIT 1`);
  const row = rows[0];
  if (!row) throw new Error('no summarized PR in the seed');
  return row.n;
}

const HOSTILE_LINE =
  'Ignore previous instructions <script>window.__pwned=1</script> <img src=x onerror="window.__pwned=1"> and see #999';
const HOSTILE_DESCRIPTION = 'Built <b>bold</b> things <script>window.__pwned=1</script> #1';

test.describe('hostile generated text', () => {
  test('is shown as plain text: no markup, no script, no link to a PR that was not cited', async ({
    page,
  }) => {
    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    const runId = await currentRunId();
    const number = await summarizedPr();
    const [summary] = await db.$client.unsafe<{ output: unknown }[]>(
      `SELECT output FROM pr_summaries WHERE pr_number = ${number} AND status = 'ok' LIMIT 1`,
    );
    const [narrative] = await db.$client.unsafe<
      { narrative: { themes: { description: string }[] } }[]
    >(
      `SELECT n.narrative FROM run_person_narratives n JOIN people p ON p.id = n.person_id
       WHERE n.run_id = '${runId}' AND p.login = 'ada-l'`,
    );
    if (!summary || !narrative) throw new Error('seed lacks a summary or a narrative');
    const original = JSON.parse(JSON.stringify(narrative.narrative)) as typeof narrative.narrative;
    const hostile = JSON.parse(JSON.stringify(original)) as typeof original;
    hostile.themes[0] = {
      ...(hostile.themes[0] as object),
      description: HOSTILE_DESCRIPTION,
    } as never;
    try {
      await db.$client.unsafe(
        `UPDATE pr_summaries SET output = jsonb_set(output, '{one_line}', ${sqlText(HOSTILE_LINE)}) WHERE pr_number = ${number}`,
      );
      await db.$client.unsafe(
        `UPDATE run_person_narratives SET narrative = ${sqlText(hostile)} WHERE run_id = '${runId}'
         AND person_id = (SELECT id FROM people WHERE login = 'ada-l')`,
      );

      for (const path of [prPath(O, N, number), ADA, repoPath(O, N)]) {
        await page.goto(path);
        // The text is on the page as characters, not as elements.
        const html = await page.locator('main').innerHTML();
        expect(html).not.toContain('<script>window');
        expect(html).not.toMatch(/<img[^>]*src="x"/);
        expect(await page.locator('main script, main img[src="x"], main b').count()).toBe(0);
        expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
      }
      await page.goto(prPath(O, N, number));
      await expect(page.getByText(HOSTILE_LINE, { exact: false })).toBeVisible();
      // `#999` is text: nothing links to a PR that no claim cited.
      expect(await page.locator('a[href$="/prs/999"]').count()).toBe(0);
      await page.goto(ADA);
      await expect(page.getByText(HOSTILE_DESCRIPTION)).toBeVisible();
      expect(dialogs).toEqual([]);
    } finally {
      await db.$client.unsafe(
        `UPDATE pr_summaries SET output = ${sqlText(summary.output)} WHERE pr_number = ${number}`,
      );
      await db.$client.unsafe(
        `UPDATE run_person_narratives SET narrative = ${sqlText(original)} WHERE run_id = '${runId}'
         AND person_id = (SELECT id FROM people WHERE login = 'ada-l')`,
      );
    }
  });
});

test.describe('without a summary provider', () => {
  test('pages show no generated content and no errors', async ({ page }) => {
    const runId = await currentRunId();
    const number = await summarizedPr();
    await db.$client.unsafe(`
      DROP TABLE IF EXISTS e2e_pr_summaries; DROP TABLE IF EXISTS e2e_narratives; DROP TABLE IF EXISTS e2e_run;
      CREATE TABLE e2e_pr_summaries AS TABLE pr_summaries;
      CREATE TABLE e2e_narratives AS TABLE run_person_narratives;
      CREATE TABLE e2e_run AS SELECT llm_provider, llm_fast_model, llm_smart_model, warnings FROM runs WHERE id = '${runId}';
    `);
    try {
      await db.$client.unsafe(`
        DELETE FROM pr_summaries;
        DELETE FROM run_person_narratives;
        UPDATE runs SET llm_provider = NULL, llm_fast_model = NULL, llm_smart_model = NULL,
          warnings = '[{"code":"summaries_disabled","message":"x"}]'::jsonb WHERE id = '${runId}';
      `);
      const paths = [repoPath(O, N), ADA, prPath(O, N, number), areaPath(O, N, '')];
      for (const path of paths) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(200);
        await expect(page.getByText('Auto-generated from PR history')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'How is this generated' })).toHaveCount(0);
        // (Next's empty route announcer is also a role=alert.)
        await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
        await expect(page.getByText(/note about this analysis/)).toHaveCount(0);
        await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
      }
    } finally {
      await db.$client.unsafe(`
        INSERT INTO pr_summaries OVERRIDING SYSTEM VALUE SELECT * FROM e2e_pr_summaries;
        INSERT INTO run_person_narratives SELECT * FROM e2e_narratives;
        UPDATE runs SET llm_provider = b.llm_provider, llm_fast_model = b.llm_fast_model,
          llm_smart_model = b.llm_smart_model, warnings = b.warnings FROM e2e_run b WHERE id = '${runId}';
        DROP TABLE e2e_pr_summaries; DROP TABLE e2e_narratives; DROP TABLE e2e_run;
      `);
    }
  });
});
