'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  parseTheme,
  THEME_COOKIE,
  THEME_MAX_AGE_SECONDS,
  type ThemeChoice,
  themeAttribute,
} from '../../lib/theme';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

/** Sent on `window` when something other than the menu changed the theme (the command menu). */
export const THEME_EVENT = 'shiplog:theme';

/** Writes the theme to the document and the cookie that the root layout reads. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  const attribute = themeAttribute(choice);
  if (attribute) root.setAttribute('data-theme', attribute);
  else root.removeAttribute('data-theme');
  // biome-ignore lint/suspicious/noDocumentCookie: a plain preference cookie, read by the root layout
  document.cookie = `${THEME_COOKIE}=${choice}; path=/; max-age=${THEME_MAX_AGE_SECONDS}; samesite=lax`;
}

/**
 * Theme menu: System, Light or Dark. The choice is stored in a cookie that the root layout reads,
 * so server-rendered pages start in the right theme without a flash.
 */
export function ThemeToggle({ initial }: { initial: ThemeChoice }) {
  const [choice, setChoice] = useState<ThemeChoice>(initial);
  const Icon = ICONS[choice];

  // The command menu can toggle the theme too: follow it.
  useEffect(() => {
    const follow = (event: Event) => {
      setChoice(parseTheme((event as CustomEvent<string>).detail));
    };
    window.addEventListener(THEME_EVENT, follow);
    return () => window.removeEventListener(THEME_EVENT, follow);
  }, []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Theme">
          <Icon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={choice}
          onValueChange={(value) => {
            const next = parseTheme(value);
            setChoice(next);
            applyTheme(next);
          }}
        >
          {OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
