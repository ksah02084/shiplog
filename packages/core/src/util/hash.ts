import { createHash, createHmac } from 'node:crypto';

/** Lowercase hex SHA-256 of a UTF-8 string. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Canonical form used for every email comparison and hash (METRICS §2.2): trimmed, lowercased. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Keyed, deterministic pseudonym for an email (normalized as above), so raw emails are never
 * stored.
 */
export function hmacEmail(key: string, email: string): string {
  return createHmac('sha256', key).update(normalizeEmail(email), 'utf8').digest('hex');
}
