import { Page } from '../../../../../../components/layout/page';
import { Skeleton } from '../../../../../../components/ui/skeleton';

/**
 * Mirrors the area page while it loads (UI 5 skeletons): the breadcrumb and path, the range
 * picker, four fact tiles, the ownership card and a table.
 */
export default function Loading() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading
      </span>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-64" />
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-8 w-72" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {['one', 'two', 'three', 'four'].map((key) => (
          <Skeleton key={key} className="h-[7.5rem] w-full" />
        ))}
      </div>
      <Skeleton className="h-72 w-full" />
      <Skeleton className="h-64 w-full" />
    </Page>
  );
}
