import { describe, expect, test } from 'vitest';
import {
  areaPathOf,
  canonicalAreaPathname,
  pathnameOf,
  prNumberOf,
  queryOf,
} from './route-address';

describe('areaPathOf', () => {
  test('is the directory the address names, each segment decoded once', () => {
    expect(areaPathOf('/r/o/n/areas')).toBe('');
    expect(areaPathOf('/r/o/n/areas/')).toBe('');
    expect(areaPathOf('/r/o/n/areas/apps/web')).toBe('apps/web');
    expect(areaPathOf('/r/o/n/areas/docs/Release%20Notes?range=6m')).toBe('docs/Release Notes');
    expect(areaPathOf('/r/o/n/areas/docs/c%23')).toBe('docs/c#');
    expect(areaPathOf('/r/o/n/areas/docs/100%25')).toBe('docs/100%');
    expect(areaPathOf('/r/o/n/areas/docs/caf%5C351')).toBe('docs/caf\\351');
  });

  test('a percent sign that was itself encoded is not decoded twice', () => {
    // The directory is literally `a%41`, which the link writes as `a%2541`.
    expect(areaPathOf('/r/o/n/areas/a%2541')).toBe('a%41');
  });

  test('a malformed escape is kept as written, so it matches no directory', () => {
    expect(areaPathOf('/r/o/n/areas/docs/%E0%A4%A')).toBe('docs/%E0%A4%A');
  });

  test('is null for anything but an area address', () => {
    expect(areaPathOf(null)).toBeNull();
    expect(areaPathOf('/r/o/n')).toBeNull();
    expect(areaPathOf('/r/o/n/areasx')).toBeNull();
    expect(areaPathOf('/r/o/n/prs/3')).toBeNull();
  });
});

describe('prNumberOf', () => {
  test('is the number text of a pull request address', () => {
    expect(prNumberOf('/r/o/n/prs/12')).toBe('12');
    expect(prNumberOf('/r/o/n/prs/12/')).toBe('12');
    expect(prNumberOf('/r/o/n/prs/012?x=1')).toBe('012');
    expect(prNumberOf('/r/o/n/prs/abc')).toBe('abc');
  });

  test('is null for other addresses', () => {
    expect(prNumberOf(null)).toBeNull();
    expect(prNumberOf('/r/o/n/prs')).toBeNull();
    expect(prNumberOf('/r/o/n/areas/prs/3')).toBeNull();
  });
});

describe('canonicalAreaPathname', () => {
  test('writes the one canonical form: an encoded slash, lower-case escapes and empty segments are normalized', () => {
    expect(canonicalAreaPathname('/r/o/n/areas/apps%2Fweb')).toBe('/r/o/n/areas/apps/web');
    expect(canonicalAreaPathname('/r/o/n/areas/apps/web')).toBe('/r/o/n/areas/apps/web');
    expect(canonicalAreaPathname('/r/o/n/areas/docs/c%23?page=2')).toBe('/r/o/n/areas/docs/c%23');
    expect(canonicalAreaPathname('/r/o/n/areas/docs/caf%c3%a9')).toBe(
      '/r/o/n/areas/docs/caf%C3%A9',
    );
    expect(canonicalAreaPathname('/r/o/n/areas/docs/100%25')).toBe('/r/o/n/areas/docs/100%25');
    expect(canonicalAreaPathname('/r/o/n/areas')).toBe('/r/o/n/areas');
    expect(canonicalAreaPathname('/r/o/n/areas//apps///web/')).toBe('/r/o/n/areas/apps/web');
  });

  test('is null outside area pages', () => {
    expect(canonicalAreaPathname('/r/o/n/people/ada')).toBeNull();
    expect(canonicalAreaPathname(null)).toBeNull();
  });
});

describe('pathnameOf and queryOf', () => {
  test('split a requested address', () => {
    expect(pathnameOf('/a/b?x=1#h')).toBe('/a/b');
    expect(queryOf('/a/b?x=1&y=2#h')).toBe('?x=1&y=2');
    expect(queryOf('/a/b')).toBe('');
  });
});
