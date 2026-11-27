import Link from 'next/link';
import { SITE_NAME } from '../../lib/site';
import type { ThemeChoice } from '../../lib/theme';
import { CommandMenu } from './command-menu';
import { ThemeToggle } from './theme-toggle';

export function Header({ theme }: { theme: ThemeChoice }) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex h-14 w-full max-w-content items-center justify-between px-6">
        <Link href="/" className="text-base font-semibold tracking-tight text-fg no-underline">
          {SITE_NAME}
        </Link>
        <div className="flex items-center gap-1">
          <CommandMenu />
          <ThemeToggle initial={theme} />
        </div>
      </div>
    </header>
  );
}
