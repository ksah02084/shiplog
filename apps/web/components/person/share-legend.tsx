import { SHARE_TIERS } from '../charts/areas-treemap';

/**
 * Legend of the person treemap's accent ramp: "no share" in gray and the three steps. The swatches
 * are the same colours the chart mixes (the accent over the surface), drawn with `color-mix`, so
 * they follow the theme; each is named in text, so colour carries nothing alone.
 */
export function ShareLegend({ name }: { name: string }) {
  return (
    <div className="flex flex-col gap-1.5 text-xs text-fg-muted">
      <p id="share-legend-title">Share of each module's own files held by {name}</p>
      <ul aria-labelledby="share-legend-title" className="flex flex-wrap gap-x-4 gap-y-1.5">
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-3 rounded-sm bg-series-other" />
          None
        </li>
        {SHARE_TIERS.map((tier) => (
          <li key={tier.id} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-3 rounded-sm"
              style={{
                background: `color-mix(in srgb, var(--accent) ${Math.round(tier.weight * 100)}%, var(--surface))`,
              }}
            />
            {tier.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
