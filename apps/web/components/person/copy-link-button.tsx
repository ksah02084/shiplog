'use client';

import { Check, Link2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../ui/button';

/**
 * Copies a link to the clipboard and says so, visibly (the icon turns into a check) and to
 * assistive technology (a status region). With `url` it copies that absolute address (the proof
 * card's canonical URL, built from `APP_BASE_URL`); without it, the address of the page as the
 * viewer sees it, range and tab included.
 */
export function CopyLinkButton({ url }: { url?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url ?? window.location.href);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.setTimeout(() => setState('idle'), 2500);
  };

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={copy}>
        {state === 'copied' ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}
        Copy link
      </Button>
      {/* The same message twice: seen (this) and announced (the status region below). */}
      <span aria-hidden="true" className="text-xs text-fg-muted">
        {state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : ''}
      </span>
      <span role="status" className="sr-only">
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Could not copy the link' : ''}
      </span>
    </>
  );
}
