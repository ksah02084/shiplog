import { describe, expect, it } from 'vitest';
import { scrubSecrets } from './scrub';

describe('scrubSecrets', () => {
  it('removes every occurrence of each secret', () => {
    expect(scrubSecrets('a tok123 b tok123 c b64==', ['tok123', 'b64=='])).toBe(
      'a *** b *** c ***',
    );
  });

  it('removes URL userinfo', () => {
    expect(scrubSecrets('fatal: https://user:pw@github.com/o/r.git', [])).toBe(
      'fatal: https://***@github.com/o/r.git',
    );
  });

  it('removes authorization header values', () => {
    expect(scrubSecrets('AUTHORIZATION: basic YWJjZA==', [])).toBe('AUTHORIZATION: basic ***');
  });

  it('leaves clean text and ignores empty secrets', () => {
    expect(scrubSecrets('nothing here', [''])).toBe('nothing here');
  });
});
