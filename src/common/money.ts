/** Formats kobo for people: 60000000n → "₦600,000.00". Never used for calculations. */
export function formatNaira(kobo: bigint): string {
  const negative = kobo < 0n;
  const abs = negative ? -kobo : kobo;
  const naira = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const k = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}₦${naira}.${k}`;
}

/** Pay cycle = calendar month in Africa/Lagos, e.g. "2026-12". */
export function payCycleOf(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`;
}

/** Start of the current calendar day in Africa/Lagos (UTC+1 all year, no daylight saving). */
export function startOfLagosDay(now: Date): Date {
  const HOUR = 3_600_000;
  const lagos = new Date(now.getTime() + HOUR);
  return new Date(
    Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) -
      HOUR,
  );
}
