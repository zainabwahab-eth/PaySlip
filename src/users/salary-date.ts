/** Salary dates are calendar dates in Nigeria. */
export const SALARY_TIME_ZONE = 'Africa/Lagos';

function lagosToday(now: Date): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SALARY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

const daysInMonth = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/**
 * Next expected salary date (YYYY-MM-DD, Lagos time) for a day of the month.
 * A day the month doesn't have falls back to its last day (31 → 28/29 Feb,
 * 30 Apr). Today counts as "next" if it is the salary day.
 */
export function nextExpectedSalaryDate(
  day: number,
  now: Date = new Date(),
): string {
  const today = lagosToday(now);
  const thisMonth = Math.min(day, daysInMonth(today.y, today.m));
  if (thisMonth >= today.d) return iso(today.y, today.m, thisMonth);
  const y = today.m === 12 ? today.y + 1 : today.y;
  const m = today.m === 12 ? 1 : today.m + 1;
  return iso(y, m, Math.min(day, daysInMonth(y, m)));
}
