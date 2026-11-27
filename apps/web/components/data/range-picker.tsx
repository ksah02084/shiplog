'use client';

import { isRangeParam } from '@shiplog/core/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { type KeptParams, monthRange, rangeHref, splitMonthRange } from '../../lib/range-href';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

const PRESETS = [
  { range: 'all', label: 'All' },
  { range: '12m', label: '12 months' },
  { range: '6m', label: '6 months' },
  { range: '90d', label: '90 days' },
] as const;

interface RangePickerProps {
  /** The page's path, for example `/r/acme/app`. */
  path: string;
  /** The active `range` param. */
  range: string;
  /** Other view parameters the new URL keeps (`metric`, `sort`, `dir`). */
  kept: KeptParams;
}

/**
 * Date range control (UI 5): preset links plus a custom month range. Every choice is a URL, so a
 * range is shareable and survives reload. The presets are plain links; the custom form needs
 * JavaScript only to compose the `YYYY-MM..YYYY-MM` value from the two month fields.
 */
export function RangePicker({ path, range, kept }: RangePickerProps) {
  const router = useRouter();
  const months = splitMonthRange(range);
  const [from, setFrom] = useState(months?.from ?? '');
  const [to, setTo] = useState(months?.to ?? '');
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // Tells tests (and nothing else) that the submit handler is attached.
  useEffect(() => setReady(true), []);
  const fromId = useId();
  const toId = useId();
  const errorId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = monthRange(from, to);
    if (next === null) {
      setError('Choose both a start and an end month.');
    } else if (!isRangeParam(next)) {
      setError('The start month must not be after the end month.');
    } else {
      setError(null);
      router.push(rangeHref(path, next, kept));
    }
  };

  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      <nav aria-label="Date range" className="flex flex-wrap gap-1">
        {PRESETS.map((preset) => {
          const active = range === preset.range;
          return (
            <Button
              key={preset.range}
              asChild
              size="sm"
              variant={active ? 'secondary' : 'ghost'}
              className={active ? 'font-semibold text-fg' : undefined}
            >
              <Link
                href={rangeHref(path, preset.range, kept)}
                aria-current={active ? 'true' : undefined}
              >
                {preset.label}
              </Link>
            </Button>
          );
        })}
      </nav>
      <form
        method="get"
        action={path}
        data-ready={ready ? 'true' : undefined}
        onSubmit={submit}
        noValidate
        className="flex flex-wrap items-end gap-2"
      >
        {/* Without JavaScript the form submits as a GET; the proxy turns from/to into `range`. */}
        {(Object.entries(kept) as [string, string | undefined][]).map(([key, value]) =>
          value ? <input key={key} type="hidden" name={key} value={value} /> : null,
        )}
        <div className="flex flex-col gap-0.5">
          <label htmlFor={fromId} className="text-xs text-fg-muted">
            From
          </label>
          <Input
            id={fromId}
            type="month"
            name="from"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="h-8 w-36"
            aria-describedby={error ? errorId : undefined}
          />
        </div>
        <div className="flex flex-col gap-0.5">
          <label htmlFor={toId} className="text-xs text-fg-muted">
            To
          </label>
          <Input
            id={toId}
            type="month"
            name="to"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="h-8 w-36"
            aria-describedby={error ? errorId : undefined}
          />
        </div>
        <Button type="submit" size="sm" variant="secondary">
          Apply
        </Button>
        {error ? (
          <p id={errorId} role="alert" className="basis-full text-xs text-fg">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}
