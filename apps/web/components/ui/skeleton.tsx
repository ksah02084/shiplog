import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

/** A placeholder block for `loading.tsx`; the pulse stops under `prefers-reduced-motion`. */
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      aria-hidden="true"
      className={cn('skeleton-pulse rounded-md bg-border', className)}
      {...props}
    />
  );
}
