import { buildSparkline } from './sparkline';

interface SparklineProps {
  values: readonly number[];
  /** Accessible summary; the weekly activity table below the tiles carries the numbers. */
  label: string;
}

/**
 * One-series sparkline drawn as plain SVG on the server (no chart library, no hydration): a 2 px
 * accent line over a faint area. The end dot is a separate overlay, because the SVG is stretched
 * to the tile's width and would squash a circle drawn inside it. Decorative beside the number it
 * accompanies.
 */
export function Sparkline({ values, label }: SparklineProps) {
  const geometry = buildSparkline(values);
  if (!geometry) return null;
  return (
    <div className="relative h-8 w-full">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        preserveAspectRatio="none"
        className="h-full w-full overflow-visible"
      >
        <path d={geometry.areaPath} className="fill-accent/10" />
        <path
          d={geometry.linePath}
          className="fill-none stroke-accent"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        aria-hidden="true"
        className="absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent"
        style={{
          left: `${(geometry.last.x / geometry.width) * 100}%`,
          top: `${(geometry.last.y / geometry.height) * 100}%`,
        }}
      />
    </div>
  );
}
