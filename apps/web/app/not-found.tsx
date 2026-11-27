import Link from 'next/link';
import { Page } from '../components/layout/page';
import { Button } from '../components/ui/button';

export default function NotFound() {
  return (
    <Page className="items-start">
      <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
      <p className="max-w-xl text-fg-muted">
        That page does not exist, or the repository address is not valid.
      </p>
      <Button asChild>
        <Link href="/">Back to start</Link>
      </Button>
    </Page>
  );
}
