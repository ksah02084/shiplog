import { Page } from '../../../../../components/layout/page';
import { Skeleton } from '../../../../../components/ui/skeleton';

/** Mirrors the repository header and one content block while the progress page loads. */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-40" />
      </div>
      <Skeleton className="h-56 w-full" />
    </Page>
  );
}
