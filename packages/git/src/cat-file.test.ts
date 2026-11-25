import { describe, expect, it } from 'vitest';
import { readBlobs, readFileAtHead } from './cat-file';
import { createStubRunner } from './testing/stub-runner';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const opts = { signal: new AbortController().signal };

function oneByteChunks(data: Buffer): Buffer[] {
  return Array.from(data, (byte) => Buffer.from([byte]));
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

describe('readBlobs', () => {
  const output = Buffer.concat([
    Buffer.from(`${SHA} blob 5\nhe\nlo\n`),
    Buffer.from(`${OTHER} missing\n`),
    Buffer.from(`${SHA} blob 0\n\n`),
    Buffer.from(`${SHA} blob 4\n`),
    Buffer.from([0, 255, 10, 1]),
    Buffer.from('\n'),
  ]);

  it('parses content that contains newlines and binary bytes, in any chunking', async () => {
    for (const chunks of [[output], oneByteChunks(output)]) {
      const git = createStubRunner(() => chunks);
      const blobs = await collect(readBlobs(git, '/r', [SHA, OTHER, SHA, SHA], opts));
      expect(blobs.map((b) => [b.sha, b.content?.length ?? null])).toEqual([
        [SHA, 5],
        [OTHER, null],
        [SHA, 0],
        [SHA, 4],
      ]);
      expect(blobs[0]?.content?.toString()).toBe('he\nlo');
      expect([...(blobs[3]?.content ?? [])]).toEqual([0, 255, 10, 1]);
    }
  });

  it('skips objects over maxBytes without buffering them, and keeps parsing after them', async () => {
    const big = Buffer.alloc(1000, 0x78);
    const stream = Buffer.concat([
      Buffer.from(`${SHA} blob 1000\n`),
      big,
      Buffer.from(`\n${OTHER} blob 3\nabc\n`),
    ]);
    for (const chunks of [[stream], oneByteChunks(stream)]) {
      const git = createStubRunner(() => chunks);
      const blobs = await collect(readBlobs(git, '/r', [SHA, OTHER], { ...opts, maxBytes: 999 }));
      expect(blobs).toEqual([
        { sha: SHA, content: null, tooLarge: true },
        { sha: OTHER, content: Buffer.from('abc') },
      ]);
    }
  });

  it('reads an object of exactly maxBytes', async () => {
    const git = createStubRunner(() => `${SHA} blob 3\nabc\n`);
    const blobs = await collect(readBlobs(git, '/r', [SHA], { ...opts, maxBytes: 3 }));
    expect(blobs[0]?.content?.toString()).toBe('abc');
  });

  it('joins a large blob delivered in many chunks quickly (no quadratic concatenation)', async () => {
    const size = 16 * 1024 * 1024;
    const content = Buffer.alloc(size, 0x61);
    const chunks = [Buffer.from(`${SHA} blob ${size}\n`)];
    for (let i = 0; i < size; i += 1024) chunks.push(content.subarray(i, i + 1024));
    chunks.push(Buffer.from('\n'));
    const git = createStubRunner(() => chunks);
    const started = performance.now();
    const blobs = await collect(readBlobs(git, '/r', [SHA], opts));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(blobs[0]?.content?.length).toBe(size);
  });

  it('rejects output that ends in the middle of an object', async () => {
    const git = createStubRunner(() => `${SHA} blob 10\nshort`);
    await expect(collect(readBlobs(git, '/r', [SHA], opts))).rejects.toMatchObject({
      code: 'GIT_PARSE_ERROR',
    });
  });

  it('rejects a malformed header', async () => {
    const git = createStubRunner(() => 'garbage\n');
    await expect(collect(readBlobs(git, '/r', [SHA], opts))).rejects.toMatchObject({
      code: 'GIT_PARSE_ERROR',
    });
  });

  it('rejects a header that never ends', async () => {
    const git = createStubRunner(() => 'x'.repeat(10_000));
    await expect(collect(readBlobs(git, '/r', [SHA], opts))).rejects.toMatchObject({
      code: 'GIT_PARSE_ERROR',
    });
  });
});

describe('readFileAtHead', () => {
  it('returns text, or null when the file is missing (names with spaces included)', async () => {
    const found = createStubRunner(() => `${SHA} blob 3\nabc\n`);
    expect(await readFileAtHead(found, '/r', '.mailmap', opts)).toBe('abc');
    const missing = createStubRunner(() => 'HEAD:a b.txt missing\n');
    expect(await readFileAtHead(missing, '/r', 'a b.txt', opts)).toBeNull();
  });
});
