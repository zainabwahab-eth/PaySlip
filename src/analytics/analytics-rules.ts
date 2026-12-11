const DAY_MS = 86_400_000;

/** Whole-number percent of `part` in `whole`, rounded down; 0 when `whole` is 0. */
export function percentOf(part: bigint, whole: bigint): number {
  return whole > 0n ? Number((part * 100n) / whole) : 0;
}

/**
 * Change from `previous` to `current` in percent, one decimal ("+18%").
 * Null when there is nothing to compare with.
 */
export function percentChange(
  current: bigint,
  previous: bigint,
): number | null {
  if (previous === 0n) return null;
  return Number(((current - previous) * 1000n) / previous) / 10;
}

/** The period of the same length just before `from`..`to` (Lagos dates, inclusive). */
export function previousPeriod(
  from: string,
  to: string,
): { from: string; to: string } {
  const start = Date.parse(`${from}T00:00:00Z`);
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - start) / DAY_MS) + 1;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { from: iso(start - days * DAY_MS), to: iso(start - DAY_MS) };
}
