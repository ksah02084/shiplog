import { Page } from '../../../../components/layout/page';
import { Skeleton } from '../../../../components/ui/skeleton';

/**
 * Mirrors the dashboard while it loads (UI 5 skeletons): the header with its range picker, the
 * row of five fact tiles, the activity chart and a table. Heights match the final layout so the
 * page does not jump when the data arrives.
 */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-8 w-80" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        {['one', 'two', 'three', 'four', 'five'].map((key) => (
          <Skeleton key={key} className="h-[7.5rem] w-full" />
        ))}
      </div>
      <Skeleton className="h-80 w-full" />
      <Skeleton className="h-96 w-full" />
    </Page>
  );
}
