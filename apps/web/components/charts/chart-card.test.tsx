// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test } from 'vitest';
import { ChartCard } from './chart-card';

afterEach(cleanup);

function renderCard() {
  render(
    <ChartCard
      title="Weekly activity"
      chart={<div data-testid="chart">chart</div>}
      table={<table data-testid="table" />}
      action={<button type="button">How is this computed</button>}
    />,
  );
}

describe('ChartCard', () => {
  test('shows the chart first and hides the table', () => {
    renderCard();
    expect(screen.getByTestId('chart').parentElement?.hidden).toBe(false);
    expect(screen.getByTestId('table').parentElement?.hidden).toBe(true);
    expect(screen.getByRole('button', { name: 'Chart' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('the toggle works from the keyboard and keeps the chart mounted', async () => {
    const user = userEvent.setup();
    renderCard();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Chart' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Table' }));
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('table').parentElement?.hidden).toBe(false);
    expect(screen.getByTestId('chart').parentElement?.hidden).toBe(true);
    expect(screen.getByRole('button', { name: 'Table' }).getAttribute('aria-pressed')).toBe('true');
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    await user.keyboard(' ');
    expect(screen.getByTestId('chart').parentElement?.hidden).toBe(false);
  });

  test('renders the action slot', () => {
    renderCard();
    expect(screen.getByRole('button', { name: 'How is this computed' })).toBeTruthy();
  });
});
