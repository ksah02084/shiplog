import { sha256Hex } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { clusterNamePrompt } from './cluster-name.v1';
import { personNarrativePrompt } from './person-narrative.v1';
import { prSummaryPrompt } from './pr-summary.v1';
import type { Prompt } from './types';

// Cached outputs are keyed by prompt version (ARCHITECTURE §8.3): any change to what a prompt asks
// for or how its input is built must come with a new version, or stale cache hits would be served
// as current. This test pins a fingerprint of every part per version. When it fails: bump the
// constant in packages/core/src/llm/prompt-versions.ts, then put the new fingerprint under the new
// version key (keep the old entry out: an old version is never produced again).

const SAMPLES = {
  'pr-summary': {
    number: 7,
    title: 'Add importer',
    body: 'Adds the importer.',
    labels: ['feature'],
    files: [{ path: 'src/a.ts', fileClass: 'source', additions: 3, deletions: 1 }],
    commitSubjects: ['wip'],
    issueTitles: ['Importer'],
    additions: 3,
    deletions: 1,
    changedFiles: 1,
  },
  'cluster-name': { module: 'api', scope: 'auth', oneLiners: ['Added login', 'Fixed logout'] },
  'person-narrative': {
    stats: {
      prsMerged: 2,
      firstContributionOn: '2025-01-01',
      lastContributionOn: '2026-01-01',
      activeWeeks: 3,
      prsByKind: { feat: 2 },
    },
    prs: [
      { number: 1, mergedOn: '2026-01-01', oneLine: 'Did a thing', kind: 'feat', areas: ['core'] },
    ],
  },
} as const;

function fingerprint(prompt: Prompt<never, unknown>, sample: unknown): string {
  return sha256Hex(
    JSON.stringify({
      tier: prompt.tier,
      effort: prompt.effort,
      maxOutputTokens: prompt.maxOutputTokens,
      schemaName: prompt.schemaName,
      system: prompt.system,
      schema: z.toJSONSchema(prompt.schema as z.ZodType),
      input: prompt.buildInput(sample as never),
    }),
  );
}

const PINNED: Record<string, string> = {
  'pr-summary@1': '3dfc6360922e848f2cb400ed917cc33107f676cf2a8c0ff62c95b23de5fac776',
  'cluster-name@1': 'be455aeaec4f030a292774151ed691f0ede3f8e97f03bf51c7cf5a5d75604a27',
  'person-narrative@1': '9e0c56aa7c84424f8d174281e5259c5015da6b8e3d8d5ba223f9735c306dd21f',
};

describe('prompt fingerprints', () => {
  const cases = [
    [prSummaryPrompt, SAMPLES['pr-summary']],
    [clusterNamePrompt, SAMPLES['cluster-name']],
    [personNarrativePrompt, SAMPLES['person-narrative']],
  ] as const;

  test.each(cases)('%# matches the pinned fingerprint of its version', (prompt, sample) => {
    const actual = fingerprint(prompt as Prompt<never, unknown>, sample);
    expect(
      actual,
      `${prompt.promptVersion} changed without a version bump (new fingerprint ${actual})`,
    ).toBe(PINNED[prompt.promptVersion]);
  });

  test('the fingerprint reacts to each part', () => {
    const base = fingerprint(prSummaryPrompt as Prompt<never, unknown>, SAMPLES['pr-summary']);
    for (const change of [
      { system: `${prSummaryPrompt.system} ` },
      { effort: 'medium' as const },
      { maxOutputTokens: 1 },
      { tier: 'smart' as const },
      { schema: z.object({ one_line: z.string() }) },
    ]) {
      const changed = { ...prSummaryPrompt, ...change } as Prompt<never, unknown>;
      expect(fingerprint(changed, SAMPLES['pr-summary'])).not.toBe(base);
    }
  });
});
