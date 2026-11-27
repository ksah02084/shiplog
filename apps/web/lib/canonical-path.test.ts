import { describe, expect, test } from 'vitest';
import { withCanonicalPerson, withCanonicalRepo } from './canonical-path';

const canonical = { owner: 'Acme', name: 'Widgets' };

describe('withCanonicalRepo', () => {
  test('swaps the repository and keeps the rest of the path and the query', () => {
    expect(withCanonicalRepo('/r/acme/old', canonical)).toBe('/r/Acme/Widgets');
    expect(withCanonicalRepo('/r/acme/old/people?sort=name&dir=asc', canonical)).toBe(
      '/r/Acme/Widgets/people?sort=name&dir=asc',
    );
    expect(withCanonicalRepo('/r/acme/old?range=6m', canonical)).toBe('/r/Acme/Widgets?range=6m');
    expect(withCanonicalRepo('/r/acme/old/areas/apps/web', canonical)).toBe(
      '/r/Acme/Widgets/areas/apps/web',
    );
  });

  test('is null for paths outside a repository', () => {
    expect(withCanonicalRepo('/methodology', canonical)).toBeNull();
    expect(withCanonicalRepo('/r/acme', canonical)).toBeNull();
  });
});

describe('withCanonicalPerson', () => {
  test('swaps the person segment and keeps the query', () => {
    expect(withCanonicalPerson('/r/a/b/people/~42?tab=prs', 'ada')).toBe(
      '/r/a/b/people/ada?tab=prs',
    );
    expect(withCanonicalPerson('/r/a/b/people/ADA', 'Ada-L')).toBe('/r/a/b/people/Ada-L');
    expect(withCanonicalPerson('/r/a/b/people/x', 'robo[bot]')).toBe('/r/a/b/people/robo%5Bbot%5D');
  });

  test('is null for other paths', () => {
    expect(withCanonicalPerson('/r/a/b/people', 'ada')).toBeNull();
    expect(withCanonicalPerson('/r/a/b', 'ada')).toBeNull();
  });
});
