import { describe, expect, test } from 'vitest';
import { parseProfileAddress } from './profile-address';

describe('parseProfileAddress', () => {
  test('reads a profile and its query', () => {
    expect(parseProfileAddress('/u/ada-l')).toEqual({ slug: 'ada-l', repo: null, query: '' });
    expect(parseProfileAddress('/u/ada-l?range=6m')).toEqual({
      slug: 'ada-l',
      repo: null,
      query: '?range=6m',
    });
    expect(parseProfileAddress('/u/ada-l/')).toEqual({ slug: 'ada-l', repo: null, query: '' });
  });

  test('reads a proof card with percent-encoded segments', () => {
    expect(parseProfileAddress('/u/%7E42/r/Acme/web%20app')).toEqual({
      slug: '~42',
      repo: { owner: 'Acme', name: 'web app' },
      query: '',
    });
  });

  test('is null for anything else', () => {
    expect(parseProfileAddress(null)).toBeNull();
    expect(parseProfileAddress('/r/acme/app')).toBeNull();
    expect(parseProfileAddress('/u')).toBeNull();
    expect(parseProfileAddress('/u/ada/r/acme')).toBeNull();
    expect(parseProfileAddress('/u/ada/r/acme/app/people')).toBeNull();
    expect(parseProfileAddress('/u/ada/opengraph-image')).toBeNull();
  });
});
