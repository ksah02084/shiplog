import Link from 'next/link';
import { SITE_NAME } from '../../lib/site';
import { methodologyPath } from '../../lib/urls';

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex w-full max-w-content items-center justify-between px-6 py-6 text-sm text-fg-muted">
        <span>{SITE_NAME}</span>
        <Link href={methodologyPath()}>Methodology</Link>
      </div>
    </footer>
  );
}
