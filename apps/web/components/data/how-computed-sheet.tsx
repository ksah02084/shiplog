'use client';

import { Info } from 'lucide-react';
import Link from 'next/link';
import { Button } from '../ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '../ui/sheet';

interface HowComputedSheetProps {
  label: string;
  short: string;
  /** Link to the full definition on the methodology page. */
  href: string;
  /** A small info icon instead of the text button, for column headers and tiles. */
  compact?: boolean;
}

export function HowComputedSheet({ label, short, href, compact = false }: HowComputedSheetProps) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        {compact ? (
          <button
            type="button"
            className="inline-flex size-[24px] shrink-0 items-center justify-center rounded-md text-fg-subtle hover:text-fg print:hidden"
          >
            <Info className="size-3.5" aria-hidden="true" />
            <span className="sr-only">How is {label} computed</span>
          </button>
        ) : (
          <Button variant="ghost" size="sm">
            How is this computed<span className="sr-only"> for {label}</span>
          </Button>
        )}
      </SheetTrigger>
      <SheetContent>
        <SheetTitle>{label}</SheetTitle>
        <SheetDescription>{short}</SheetDescription>
        <Link href={href}>Read the full definition</Link>
      </SheetContent>
    </Sheet>
  );
}
