/** Geometry of a sparkline: SVG path data for the line and the area under it. */
export interface SparklineGeometry {
  width: number;
  height: number;
  linePath: string;
  areaPath: string;
  /** The last point, marked with a dot. */
  last: { x: number; y: number };
  /** Largest plotted value (after bucketing). */
  max: number;
}

export interface SparklineOptions {
  width?: number;
  height?: number;
  /** Space kept free around the line so the stroke is not clipped. */
  padding?: number;
  /** Series longer than this are averaged into buckets (a weekly series of ten years is 520 points). */
  maxPoints?: number;
}

/**
 * Averages consecutive values into at most `maxPoints` buckets, aligned to the end of the series so
 * the newest bucket is always a full one and only the oldest may be short. Averaging (not summing)
 * keeps the scale of a weekly series, so a long history does not look busier than a short one.
 * Shorter series are returned as is.
 */
export function bucketSeries(values: readonly number[], maxPoints: number): number[] {
  if (values.length <= maxPoints) return [...values];
  const size = Math.ceil(values.length / maxPoints);
  const buckets: number[] = [];
  for (let end = values.length; end > 0; end -= size) {
    const slice = values.slice(Math.max(0, end - size), end);
    buckets.push(slice.reduce((sum, value) => sum + value, 0) / slice.length);
  }
  return buckets.reverse();
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Pure geometry for a one-series sparkline: a 2 px line and a faint area on a zero baseline, so
 * a quiet repository reads as flat rather than as a different scale. Null below two points.
 */
export function buildSparkline(
  values: readonly number[],
  options: SparklineOptions = {},
): SparklineGeometry | null {
  const { width = 120, height = 32, padding = 2, maxPoints = 52 } = options;
  const points = bucketSeries(values, maxPoints);
  if (points.length < 2) return null;

  const max = Math.max(...points, 0);
  const innerWidth = width - padding * 2;
  const innerHeight = height - padding * 2;
  const coordinates = points.map((value, index) => ({
    x: round(padding + (innerWidth * index) / (points.length - 1)),
    y: round(padding + innerHeight - (max === 0 ? 0 : (innerHeight * value) / max)),
  }));
  const first = coordinates[0];
  const last = coordinates.at(-1);
  if (!first || !last) return null;

  const linePath = coordinates
    .map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'}${x} ${y}`)
    .join(' ');
  const base = round(padding + innerHeight);
  return {
    width,
    height,
    linePath,
    areaPath: `${linePath} L${last.x} ${base} L${first.x} ${base} Z`,
    last,
    max,
  };
}
