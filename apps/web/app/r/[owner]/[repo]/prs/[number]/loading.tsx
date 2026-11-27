import { Page } from '../../../../../../components/layout/page';
import { Skeleton } from '../../../../../../components/ui/skeleton';

/** Mirrors the pull request page while it loads: the title, the facts card and two tables. */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-8 w-96 max-w-full" />
        <Skeleton className="h-6 w-80 max-w-full" />
      </div>
      <Skeleton className="h-56 w-full" />
      <Skeleton className="h-64 w-full" />
      <Skeleton className="h-40 w-full" />
    </Page>
  );
}
