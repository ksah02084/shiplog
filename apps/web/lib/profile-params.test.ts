import { describe, expect, test } from 'vitest';
import { canonicalProfileRedirect, parseProfileView } from './profile-params';

describe('parseProfileView', () => {
  test('defaults to all time and drops invalid ranges', () => {
    expect(parseProfileView({})).toMatchObject({ range: 'all', canonicalQuery: '' });
    expect(parseProfileView({ range: 'forever' })).toMatchObject({
      range: 'all',
      canonicalQuery: '',
      requestedQuery: '?range=forever',
    });
  });

  test('keeps valid presets and month ranges', () => {
    expect(parseProfileView({ range: '12m' })).toMatchObject({
      range: '12m',
      canonicalQuery: '?range=12m',
      requestedQuery: '?range=12m',
    });
    expect(parseProfileView({ range: '2025-01..2025-06' }).range).toBe('2025-01..2025-06');
  });

  test('reads the custom range form fields', () => {
    expect(parseProfileView({ range: 'custom', from: '2025-01', to: '2025-03' }).range).toBe(
      '2025-01..2025-03',
    );
  });

  test('takes the first of a repeated parameter', () => {
    expect(parseProfileView({ range: ['6m', '90d'] }).range).toBe('6m');
  });
});

describe('canonicalProfileRedirect', () => {
  test('redirects a non-canonical query on a profile', () => {
    expect(canonicalProfileRedirect('/u/ada', { range: 'all' })).toBe('/u/ada');
    expect(canonicalProfileRedirect('/u/ada', { range: 'bad' })).toBe('/u/ada');
    expect(canonicalProfileRedirect('/u/ada/', { range: 'bad' })).toBe('/u/ada');
  });

  test('leaves canonical profiles and other paths alone', () => {
    expect(canonicalProfileRedirect('/u/ada', {})).toBeNull();
    expect(canonicalProfileRedirect('/u/ada', { range: '6m' })).toBeNull();
    expect(canonicalProfileRedirect('/u/ada/r/acme/app', { range: 'bad' })).toBeNull();
    expect(canonicalProfileRedirect('/r/acme/app', { range: 'bad' })).toBeNull();
  });
});
