import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * The one container every page renders into: the layout's `<main>` supplies the outer padding, and
 * this stacks the page's sections with a fixed gap, so every page type starts at the same height.
 */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-6 [&>*]:min-w-0', className)}>{children}</div>
  );
}
