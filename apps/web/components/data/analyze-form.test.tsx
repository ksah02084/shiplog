// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const analyzeRepo = vi.hoisted(() => vi.fn());
vi.mock('../../app/actions', () => ({ analyzeRepo }));

import { AnalyzeForm } from './analyze-form';

const INVALID = 'That does not look like a GitHub repository. Use owner/repo or a github.com URL.';

beforeEach(() => {
  analyzeRepo.mockReset();
  analyzeRepo.mockResolvedValue(null);
});
afterEach(cleanup);

describe('AnalyzeForm client-side check', () => {
  test('a bad address is reported on submit without calling the server action', async () => {
    const user = userEvent.setup();
    render(<AnalyzeForm />);
    await user.type(screen.getByLabelText('GitHub repository'), 'https://gitlab.com/a/b');
    await user.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(screen.getByRole('alert').textContent).toBe(INVALID);
    expect(screen.getByLabelText('GitHub repository').getAttribute('aria-invalid')).toBe('true');
    expect(analyzeRepo).not.toHaveBeenCalled();
  });

  test('is checked on blur too, and typing clears the message', async () => {
    const user = userEvent.setup();
    render(<AnalyzeForm />);
    const input = screen.getByLabelText('GitHub repository');
    await user.type(input, 'nope');
    await user.tab();
    expect(screen.getByRole('alert').textContent).toBe(INVALID);
    await user.type(input, 'x');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('an empty field is not flagged on blur', async () => {
    const user = userEvent.setup();
    render(<AnalyzeForm />);
    await user.click(screen.getByLabelText('GitHub repository'));
    await user.tab();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a valid address goes to the server action, which stays authoritative', async () => {
    const user = userEvent.setup();
    render(<AnalyzeForm />);
    await user.type(screen.getByLabelText('GitHub repository'), 'https://github.com/acme/app');
    await user.keyboard('{Enter}');
    expect(analyzeRepo).toHaveBeenCalledOnce();
    const form = analyzeRepo.mock.calls[0]?.[1] as FormData;
    expect(form.get('repo')).toBe('https://github.com/acme/app');
  });

  test('a server-side failure is shown when the address looked fine', async () => {
    analyzeRepo.mockResolvedValue({
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      message: 'Too many analyses are running right now. Please try again later.',
    });
    const user = userEvent.setup();
    render(<AnalyzeForm />);
    await user.type(screen.getByLabelText('GitHub repository'), 'acme/app');
    await user.click(screen.getByRole('button', { name: 'Analyze' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Too many analyses');
  });
});

describe('AnalyzeForm retry mode', () => {
  test('posts the fixed address with a single button', async () => {
    const user = userEvent.setup();
    render(<AnalyzeForm repo="acme/app" submitLabel="Try again" />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const form = analyzeRepo.mock.calls[0]?.[1] as FormData;
    expect(form.get('repo')).toBe('acme/app');
  });
});
