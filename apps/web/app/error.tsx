'use client';

import { userMessage } from '@shiplog/core/client';
import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { Page } from '../components/layout/page';
import { Button } from '../components/ui/button';

/**
 * Route error boundary. Shows only generic copy and the error digest, which links the screen to
 * the server log entry; the error itself is never rendered.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <Page className="items-start">
      <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
        <AlertCircle className="size-6 text-critical" aria-hidden="true" />
        Something went wrong
      </h1>
      <p className="max-w-xl text-fg-muted">{userMessage('INTERNAL')}</p>
      {error.digest ? (
        <p className="text-sm text-fg-subtle">
          Reference: <code>{error.digest}</code>
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={reset}>Try again</Button>
        <Button asChild variant="secondary">
          <Link href="/">Back to start</Link>
        </Button>
      </div>
    </Page>
  );
}
