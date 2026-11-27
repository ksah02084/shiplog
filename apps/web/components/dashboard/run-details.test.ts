import type { RunInfo } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { buildRunDetails, ownershipText } from './run-details';

const run: RunInfo = {
  id: 'r1',
  repoId: 1,
  kind: 'full',
  status: 'partial',
  finishedAt: new Date('2026-03-02T12:00:00Z'),
  headSha: 'abcdef0123456789abcdef0123456789abcdef01',
  ownershipMethod: 'sampled',
  ownershipCoverage: 0.64,
  llm: null,
  stages: [
    { id: 'cloning', status: 'done', durationMs: 42_000 },
    { id: 'summarizing', status: 'skipped', durationMs: null },
  ],
  warnings: [
    { code: 'ownership_sampled', message: 'dev text' },
    // @ts-expect-error a code from a newer build is skipped, not shown
    { code: 'from_the_future', message: 'x' },
  ],
};

describe('buildRunDetails', () => {
  test('states the as-of date, short sha, ownership method and that summaries are off', () => {
    const details = buildRunDetails(run);
    expect(details.triggerText).toBe('Data as of Mar 2, 2026 · abcdef0');
    const facts = Object.fromEntries(details.facts.map((fact) => [fact.label, fact.value]));
    expect(facts.Ownership).toBe('Estimated from a sample (64% of lines)');
    expect(facts.Summaries).toBe('Summaries disabled');
    expect(facts.Commit).toBe(run.headSha);
  });

  test('stages carry labels and durations; warnings use core copy', () => {
    const details = buildRunDetails(run);
    expect(details.stages).toEqual([
      { label: 'Cloning', status: 'done', duration: '42s' },
      { label: 'Summarizing', status: 'skipped', duration: null },
    ]);
    expect(details.warnings).toEqual(['Code ownership is estimated from a sample of files.']);
  });

  test('names the summary provider and models when enabled', () => {
    const details = buildRunDetails({
      ...run,
      llm: { provider: 'anthropic', fastModel: 'fast', smartModel: 'smart' },
    });
    expect(details.facts.find((fact) => fact.label === 'Summaries')?.value).toBe(
      'anthropic · fast · smart',
    );
  });
});

describe('ownershipText', () => {
  test('full and unknown', () => {
    expect(ownershipText({ ownershipMethod: 'full', ownershipCoverage: 1 })).toBe(
      'Full blame (100% of lines)',
    );
    expect(ownershipText({ ownershipMethod: null, ownershipCoverage: null })).toBe('Not available');
  });
});
