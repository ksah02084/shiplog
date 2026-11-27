'use client';

import '../styles/globals.css';

// Rendered instead of the root layout when the layout itself fails, so it carries its own html
// and body. Plain elements: the shell components may be what failed.
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col items-start gap-4 p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
        <p className="text-fg-muted">Something went wrong on our side. Please try again later.</p>
        <button
          type="button"
          onClick={reset}
          className="h-9 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
        >
          Try again
        </button>
      </body>
    </html>
  );
}
