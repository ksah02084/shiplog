// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ThemeToggle } from './theme-toggle';

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme');
  // biome-ignore lint/suspicious/noDocumentCookie: clearing the cookie the component under test writes
  document.cookie = 'theme=; max-age=0; path=/';
});
afterEach(cleanup);

async function choose(label: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Theme' }));
  await user.click(await screen.findByRole('menuitemradio', { name: label }));
}

describe('ThemeToggle', () => {
  test('choosing dark sets the attribute and persists a cookie', async () => {
    render(<ThemeToggle initial="system" />);
    await choose('Dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.cookie).toContain('theme=dark');
  });

  test('choosing system removes the attribute so the media query applies', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    render(<ThemeToggle initial="light" />);
    await choose('System');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(document.cookie).toContain('theme=system');
  });

  test('the menu is operable from the keyboard', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle initial="system" />);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menuitemradio', { name: 'Light' })).toBeTruthy();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
});
