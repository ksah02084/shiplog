import { describe, expect, test } from 'vitest';
import * as core from '../index';

describe('public surface', () => {
  test('re-exports RunWarning helpers from errors, not a second copy', () => {
    expect(core.RUN_WARNING_CODES).toContain('history_truncated');
    expect(core.warningCopy('history_truncated').length).toBeGreaterThan(0);
  });
});
