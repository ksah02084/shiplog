import { describe, expect, test } from 'vitest';
import { absoluteUrl, SITE_NAME } from './site';

test('names the site', () => {
  expect(SITE_NAME).toBe('ShipLog');
});

describe('absoluteUrl', () => {
  test('joins the base URL and a path', () => {
    expect(absoluteUrl('https://shiplog.example', '/u/ada')).toBe('https://shiplog.example/u/ada');
    expect(absoluteUrl('https://shiplog.example/', '/u/ada?range=6m')).toBe(
      'https://shiplog.example/u/ada?range=6m',
    );
    expect(absoluteUrl('http://localhost:3000///', '/')).toBe('http://localhost:3000/');
  });

  test('keeps a path prefix of the base URL', () => {
    expect(absoluteUrl('https://example.com/shiplog/', '/u/ada')).toBe(
      'https://example.com/shiplog/u/ada',
    );
  });
});
