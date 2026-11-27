// Theme preference (UI 1). The cookie holds the explicit choice; no cookie means "system", which
// the stylesheet resolves with `prefers-color-scheme`, so the first paint is always right.

export const THEME_COOKIE = 'theme';
export const THEME_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export const THEME_CHOICES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

/** The stored choice, or `system` for a missing or unknown cookie value. */
export function parseTheme(value: string | undefined): ThemeChoice {
  return THEME_CHOICES.find((choice) => choice === value) ?? 'system';
}

/** The `data-theme` attribute for the root element: only explicit choices set it. */
export function themeAttribute(choice: ThemeChoice): 'light' | 'dark' | undefined {
  return choice === 'system' ? undefined : choice;
}
