import { warningCopy } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { displayWarnings } from './warnings';

describe('displayWarnings', () => {
  test('uses the core copy, not the stored developer message', () => {
    expect(displayWarnings([{ code: 'summaries_capped' }])).toEqual([
      { code: 'summaries_capped', message: warningCopy('summaries_capped') },
    ]);
  });

  test('leaves out unknown codes and the informational "summaries disabled" note', () => {
    const shown = displayWarnings([
      { code: 'summaries_disabled' },
      { code: 'from_the_future' as never },
      { code: 'llm_auth_failed' },
    ]);
    expect(shown.map((w) => w.code)).toEqual(['llm_auth_failed']);
  });
});
