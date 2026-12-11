/** Africa/Lagos is UTC+1 all year (no daylight saving). */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "11 Dec 2026, 14:05 WAT" for receipts and emails. */
export function formatLagosDateTime(date: Date): string {
  const text = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${text} WAT`;
}

/** Lagos calendar date of an instant, e.g. "2026-12-11". */
export function lagosDate(date: Date): string {
  return new Date(date.getTime() + HOUR).toISOString().slice(0, 10);
}

/** Start of a Lagos calendar day ("YYYY-MM-DD") as an instant. */
export function startOfLagosDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - HOUR);
}

/** Start of the next Lagos day, i.e. the exclusive end of `day`. */
export function endOfLagosDate(day: string): Date {
  return new Date(startOfLagosDate(day).getTime() + DAY);
}

/** Start of the Lagos calendar month `monthsBack` months before the one `now` is in. */
export function startOfLagosMonth(now: Date, monthsBack = 0): Date {
  const lagos = new Date(now.getTime() + HOUR);
  return new Date(
    Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth() - monthsBack, 1) -
      HOUR,
  );
}
