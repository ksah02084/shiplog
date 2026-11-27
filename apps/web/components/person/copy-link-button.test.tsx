// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CopyLinkButton } from './copy-link-button';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CopyLinkButton', () => {
  test('copies the given absolute URL and says so, in text and to assistive technology', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    render(<CopyLinkButton url="https://shiplog.example/u/ada-l" />);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith('https://shiplog.example/u/ada-l');
    await waitFor(() => expect(screen.getByText('Copied')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toBe('Link copied');
  });

  test('says when it could not copy', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    render(<CopyLinkButton url="https://shiplog.example/u/ada-l" />);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(screen.getByText("Couldn't copy")).toBeTruthy());
    expect(screen.getByRole('status').textContent).toBe('Could not copy the link');
  });

  test('without a URL it copies the address of the page', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    render(<CopyLinkButton />);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(window.location.href);
  });
});
