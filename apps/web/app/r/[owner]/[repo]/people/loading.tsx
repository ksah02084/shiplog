import { Page } from '../../../../../components/layout/page';
import { Skeleton } from '../../../../../components/ui/skeleton';

/** Mirrors the people page: title, range picker, filter and a table. */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-80" />
      </div>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-[32rem] w-full" />
    </Page>
  );
}
