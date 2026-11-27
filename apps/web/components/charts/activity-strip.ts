/** One cell of the activity strip: a week, or a month when the history is long. */
export interface StripCell {
  /** Start of the period, `YYYY-MM-DD`: the week Monday, or the first of the month. */
  start: string;
  /** Weeks with a contribution in the period (a week is 0 or 1). */
  activeWeeks: number;
  /** Weeks the period covers (1 for a week). */
  weeks: number;
  /** 0 (quiet) to 4: the share of the period's weeks that were active, in quarters. */
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ActivityStrip {
  granularity: 'week' | 'month';
  cells: StripCell[];
  activeWeeks: number;
  totalWeeks: number;
}

/** A strip longer than this many weeks is drawn by month: 500 cells are slivers. */
export const MAX_STRIP_WEEKS = 104;

const levelOf = (active: number, weeks: number): StripCell['level'] => {
  if (active <= 0 || weeks <= 0) return 0;
  return Math.max(1, Math.min(4, Math.ceil((active / weeks) * 4))) as StripCell['level'];
};

/**
 * The weekly activity strip of the sustainability card (UI 2.4, METRICS 7.6): one cell per week,
 * lit when the person contributed in it. Past `maxWeeks` weeks the cells are months and the level
 * says how many of the month's weeks were active. Binary per week, so it carries no hidden score.
 */
export function buildActivityStrip(
  weeks: readonly string[],
  active: readonly boolean[],
  maxWeeks: number = MAX_STRIP_WEEKS,
): ActivityStrip {
  const activeWeeks = active.filter(Boolean).length;
  if (weeks.length <= maxWeeks) {
    return {
      granularity: 'week',
      activeWeeks,
      totalWeeks: weeks.length,
      cells: weeks.map((start, index) => ({
        start,
        weeks: 1,
        activeWeeks: active[index] ? 1 : 0,
        level: active[index] ? 4 : 0,
      })),
    };
  }
  const months = new Map<string, { activeWeeks: number; weeks: number }>();
  weeks.forEach((week, index) => {
    const month = `${week.slice(0, 7)}-01`;
    const bucket = months.get(month) ?? { activeWeeks: 0, weeks: 0 };
    bucket.weeks += 1;
    if (active[index]) bucket.activeWeeks += 1;
    months.set(month, bucket);
  });
  return {
    granularity: 'month',
    activeWeeks,
    totalWeeks: weeks.length,
    cells: [...months.entries()].map(([start, bucket]) => ({
      start,
      weeks: bucket.weeks,
      activeWeeks: bucket.activeWeeks,
      level: levelOf(bucket.activeWeeks, bucket.weeks),
    })),
  };
}

/** A short text summary of the strip, for the accessible name. */
export function summarizeStrip(strip: ActivityStrip): string {
  if (strip.totalWeeks === 0) return 'No weeks in this range.';
  return `Active in ${strip.activeWeeks} of ${strip.totalWeeks} weeks.`;
}
