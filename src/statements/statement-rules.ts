/** Kobo as a plain decimal naira string for CSV: 15002500n → "150025.00". No floats. */
export function koboToDecimal(kobo: bigint): string {
  const negative = kobo < 0n;
  const abs = negative ? -kobo : kobo;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * One CSV cell. Quotes when needed, and defuses spreadsheet formulas: a text
 * cell starting with = + - @ (or a tab/CR) gets a leading apostrophe.
 */
export function csvCell(value: string, text = true): string {
  const safe = text && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export interface StatementLineInput {
  amount: bigint;
}

/** Running balances and totals. closing = opening + credits - debits, always. */
export function runningBalances<T extends StatementLineInput>(
  opening: bigint,
  lines: T[],
): {
  lines: (T & { balance: bigint })[];
  totalCredits: bigint;
  totalDebits: bigint;
  closing: bigint;
} {
  let balance = opening;
  let totalCredits = 0n;
  let totalDebits = 0n;
  const out = lines.map((l) => {
    balance += l.amount;
    if (l.amount >= 0n) totalCredits += l.amount;
    else totalDebits -= l.amount;
    return { ...l, balance };
  });
  return { lines: out, totalCredits, totalDebits, closing: balance };
}
