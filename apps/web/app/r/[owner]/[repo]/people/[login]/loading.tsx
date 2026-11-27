import { Page } from '../../../../../../components/layout/page';
import { Skeleton } from '../../../../../../components/ui/skeleton';

/** Mirrors the profile: header, tabs, key figures and the six impact cards. */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex items-start gap-4">
        <Skeleton className="size-14 rounded-full" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-72" />
        </div>
      </div>
      <Skeleton className="h-8 w-80" />
      <Skeleton className="h-11 w-full" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {['commits', 'lines', 'opened', 'files'].map((id) => (
          <Skeleton key={id} className="h-32" />
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {['a', 'b', 'c', 'd', 'e', 'f'].map((id) => (
          <Skeleton key={id} className="h-72" />
        ))}
      </div>
    </Page>
  );
}
