/** Delimiters of the untrusted data block (ARCHITECTURE §8.3). */
export const DATA_OPEN = '<untrusted_pr_data>';
export const DATA_CLOSE = '</untrusted_pr_data>';

/** Caps a string to `max` characters, ending with an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Wraps untrusted data as one JSON document between delimiters. JSON string escaping plus
 * escaping `<` means nothing inside the data (a fake closing delimiter, an HTML tag, a quote) can
 * end the block or be read as markup; the system prompt says the block is data to describe.
 */
export function untrustedBlock(data: unknown): string {
  return `${DATA_OPEN}\n${JSON.stringify(data).replace(/</g, '\\u003c')}\n${DATA_CLOSE}`;
}
