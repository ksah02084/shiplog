import { describe, expect, test } from 'vitest';
import { repoOfPath } from './repo-address';

describe('repoOfPath', () => {
  test('finds the repository of repository pages and their images', () => {
    expect(repoOfPath('/r/acme/app')).toEqual({ owner: 'acme', name: 'app' });
    expect(repoOfPath('/r/acme/app/people/ada')).toEqual({ owner: 'acme', name: 'app' });
    expect(repoOfPath('/r/acme/app/opengraph-image')).toEqual({ owner: 'acme', name: 'app' });
  });

  test('finds the repository of a proof card', () => {
    expect(repoOfPath('/u/ada/r/acme/app')).toEqual({ owner: 'acme', name: 'app' });
    expect(repoOfPath('/u/ada/r/a%20b/c/opengraph-image')).toEqual({ owner: 'a b', name: 'c' });
  });

  test('is null elsewhere, and for a broken escape', () => {
    expect(repoOfPath('/')).toBeNull();
    expect(repoOfPath('/u/ada')).toBeNull();
    expect(repoOfPath('/methodology')).toBeNull();
    expect(repoOfPath('/r/acme')).toBeNull();
    expect(repoOfPath('/r/acme/100%')).toBeNull();
  });
});
