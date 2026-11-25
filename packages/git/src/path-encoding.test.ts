import { describe, expect, it } from 'vitest';
import { decodePath, escapePathBytes, unescapePathBytes } from './path-encoding';

describe('decodePath', () => {
  it('returns valid UTF-8 unchanged and unflagged', () => {
    expect(decodePath(Buffer.from('ünï/ファイル\\351.txt'))).toEqual({
      path: 'ünï/ファイル\\351.txt',
      isEscaped: false,
    });
  });

  it('C-quotes invalid UTF-8 (Latin-1 café)', () => {
    expect(decodePath(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74]))).toEqual({
      path: 'caf\\351.txt',
      isEscaped: true,
    });
  });

  it('keeps paths that differ in one invalid byte distinct', () => {
    const a = decodePath(Buffer.from([0x63, 0xe9]));
    const b = decodePath(Buffer.from([0x63, 0xe8]));
    expect(a.path).not.toBe(b.path);
  });
});

describe('escapePathBytes / unescapePathBytes', () => {
  it('round-trips every byte value', () => {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    expect(unescapePathBytes(escapePathBytes(all))).toEqual(all);
  });

  it('is deterministic and uses git-style escapes', () => {
    const bytes = Buffer.from([0x61, 0x5c, 0x22, 0x0a, 0x09, 0x01, 0x7f, 0xff]);
    expect(escapePathBytes(bytes)).toBe('a\\\\\\"\\n\\t\\001\\177\\377');
  });

  it('does not confuse an escaped backslash followed by digits with an octal escape', () => {
    const bytes = Buffer.from('\\351');
    expect(unescapePathBytes(escapePathBytes(bytes))).toEqual(bytes);
  });

  it('rejects an invalid escape', () => {
    expect(() => unescapePathBytes('\\q')).toThrow(RangeError);
  });
});
