/**
 * Splits a byte stream at a single-byte `separator` (NUL or LF) without decoding. Pieces may span
 * chunks; empty pieces between separators are kept, an empty trailing piece is dropped.
 */
export async function* splitBytes(
  chunks: AsyncIterable<Buffer>,
  separator: 0x00 | 0x0a,
): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  for await (const chunk of chunks) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(separator, start);
      if (end === -1) {
        if (start < chunk.length) parts.push(chunk.subarray(start));
        break;
      }
      parts.push(chunk.subarray(start, end));
      yield parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts);
      parts = [];
      start = end + 1;
    }
  }
  if (parts.length > 0) yield Buffer.concat(parts);
}

/** Like `splitBytes`, decoding each piece as lossy UTF-8 (invalid bytes become U+FFFD). */
export async function* splitStream(
  chunks: AsyncIterable<Buffer>,
  separator: '\0' | '\n',
): AsyncGenerator<string> {
  for await (const piece of splitBytes(chunks, separator === '\0' ? 0x00 : 0x0a)) {
    yield piece.toString('utf8');
  }
}
