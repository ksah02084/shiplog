import { describe, expect, test } from 'vitest';
import { clientKey, createRateLimiter, SHARED_KEY } from './rate-limit';

describe('createRateLimiter', () => {
  test('allows up to the per-key limit in a window, then refuses until calls age out', () => {
    let at = 1000;
    const limiter = createRateLimiter({
      perKeyLimit: 3,
      globalLimit: 100,
      windowMs: 10_000,
      now: () => at,
    });
    expect([1, 2, 3, 4].map(() => limiter.check('a'))).toEqual(['ok', 'ok', 'ok', 'key_limited']);
    at += 9_999;
    expect(limiter.check('a')).toBe('key_limited');
    at += 2;
    expect(limiter.check('a')).toBe('ok');
  });

  test('keys do not share a per-key budget', () => {
    const limiter = createRateLimiter({
      perKeyLimit: 1,
      globalLimit: 100,
      windowMs: 1000,
      now: () => 0,
    });
    expect(limiter.check('a')).toBe('ok');
    expect(limiter.check('a')).toBe('key_limited');
    expect(limiter.check('b')).toBe('ok');
  });

  test('a global ceiling stops a flood of invented keys', () => {
    let at = 0;
    const limiter = createRateLimiter({
      perKeyLimit: 5,
      globalLimit: 10,
      windowMs: 1000,
      now: () => at,
    });
    const decisions = Array.from({ length: 14 }, (_, index) => limiter.check(`spoofed-${index}`));
    expect(decisions.filter((decision) => decision === 'ok')).toHaveLength(10);
    expect(decisions.slice(10)).toEqual([
      'global_limited',
      'global_limited',
      'global_limited',
      'global_limited',
    ]);
    // Every key is now refused, a well-behaved one included, until the window passes.
    expect(limiter.check('honest')).toBe('global_limited');
    at += 1001;
    expect(limiter.check('honest')).toBe('ok');
  });

  test('calls refused for one key do not eat the global budget', () => {
    const limiter = createRateLimiter({
      perKeyLimit: 1,
      globalLimit: 3,
      windowMs: 1000,
      now: () => 0,
    });
    expect(limiter.check('noisy')).toBe('ok');
    for (let call = 0; call < 50; call += 1) expect(limiter.check('noisy')).toBe('key_limited');
    expect(limiter.check('b')).toBe('ok');
    expect(limiter.check('c')).toBe('ok');
  });

  test('a flood of new keys cannot evict a well-behaved key before the ceiling trips', () => {
    const limiter = createRateLimiter({
      perKeyLimit: 2,
      globalLimit: 50,
      windowMs: 1_000_000,
      maxKeys: 5,
      now: () => 0,
    });
    // `maxKeys` is raised to the global ceiling, so all 50 live keys fit.
    expect(limiter.check('honest')).toBe('ok');
    expect(limiter.check('honest')).toBe('ok');
    let refused = 0;
    for (let index = 0; index < 500; index += 1) {
      if (limiter.check(`flood-${index}`) === 'global_limited') refused += 1;
    }
    expect(refused).toBeGreaterThan(400);
    // The honest key still has its history, so it is still limited rather than starting afresh.
    expect(limiter.check('honest')).not.toBe('ok');
  });

  test('expired keys are the ones evicted when the map is full', () => {
    let at = 0;
    const limiter = createRateLimiter({
      perKeyLimit: 1,
      globalLimit: 6,
      windowMs: 100,
      maxKeys: 5,
      now: () => at,
    });
    for (let index = 0; index < 5; index += 1) limiter.check(`old-${index}`);
    at = 1000;
    for (let index = 0; index < 5; index += 1) expect(limiter.check(`new-${index}`)).toBe('ok');
    expect(limiter.check('new-0')).toBe('key_limited');
  });
});

describe('clientKey', () => {
  test('with no trusted proxy the key is the rightmost hop, so an invented left side changes nothing', () => {
    expect(clientKey('203.0.113.9', 0)).toBe('203.0.113.9');
    expect(clientKey('1.1.1.1, 2.2.2.2, 203.0.113.9', 0)).toBe('203.0.113.9');
  });

  test('trusted hops are skipped from the right', () => {
    expect(clientKey('6.6.6.6, 203.0.113.9, 10.0.0.2', 1)).toBe('203.0.113.9');
    expect(clientKey('6.6.6.6, 203.0.113.9, 10.0.0.2', 2)).toBe('6.6.6.6');
  });

  test('without a header, with too few hops, or with a non-address everyone shares one key', () => {
    expect(clientKey(null, 0)).toBe(SHARED_KEY);
    expect(clientKey('', 0)).toBe(SHARED_KEY);
    expect(clientKey('203.0.113.9', 1)).toBe(SHARED_KEY);
    expect(clientKey('<script>alert(1)</script>', 0)).toBe(SHARED_KEY);
    expect(clientKey(`${'1'.repeat(100)}`, 0)).toBe(SHARED_KEY);
  });

  test('IPv6 addresses are lowercased and kept whole', () => {
    expect(clientKey('2001:DB8::1', 0)).toBe('2001:db8::1');
  });
});
