'use client';

import { type ReactNode, useId, useState } from 'react';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

interface ChartCardProps {
  title: string;
  /** The client chart. Stays mounted while the table is shown, so toggling does not re-draw it. */
  chart: ReactNode;
  /** The same data as a server-rendered table. */
  table: ReactNode;
  /** Right-hand slot, usually `<HowComputed metricId=... />`. */
  action?: ReactNode;
  /** Always-visible note under the chart or table. */
  footer?: ReactNode;
}

/**
 * Card around every chart (UI 2.1): title, a Chart | Table toggle that is plain buttons (keyboard
 * and screen-reader friendly), and a slot for the "How is this computed" link.
 */
export function ChartCard({ title, chart, table, action, footer }: ChartCardProps) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const panelId = useId();

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle>{title}</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <fieldset className="flex gap-1 border-0 p-0">
            <legend className="sr-only">Show {title} as</legend>
            {(['chart', 'table'] as const).map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={view === option ? 'secondary' : 'ghost'}
                aria-pressed={view === option}
                aria-controls={`${panelId}-${option}`}
                onClick={() => setView(option)}
              >
                {option === 'chart' ? 'Chart' : 'Table'}
              </Button>
            ))}
          </fieldset>
          {action}
        </div>
      </CardHeader>
      <CardContent>
        <div id={`${panelId}-chart`} hidden={view !== 'chart'}>
          {chart}
        </div>
        <div id={`${panelId}-table`} hidden={view !== 'table'}>
          {table}
        </div>
        {footer ? <div className="mt-3">{footer}</div> : null}
      </CardContent>
    </Card>
  );
}
