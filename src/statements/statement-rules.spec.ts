import { describe, expect, it } from 'vitest';
import { csvCell, koboToDecimal, runningBalances } from './statement-rules.js';

describe('statement rules', () => {
  it('formats kobo without floats', () => {
    expect(koboToDecimal(15002500n)).toBe('150025.00');
    expect(koboToDecimal(5n)).toBe('0.05');
    expect(koboToDecimal(-250n)).toBe('-2.50');
    expect(koboToDecimal(0n)).toBe('0.00');
  });

  it('quotes and defuses formulas in text cells', () => {
    expect(csvCell('Rent, December')).toBe('"Rent, December"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2.50', false)).toBe('-2.50');
  });

  it('closing = opening + credits - debits', () => {
    const r = runningBalances(1000n, [
      { amount: 50000n },
      { amount: -20000n },
      { amount: -500n },
      { amount: 20000n },
    ]);
    expect(r.lines.map((l) => l.balance)).toEqual([
      51000n,
      31000n,
      30500n,
      50500n,
    ]);
    expect(r.totalCredits).toBe(70000n);
    expect(r.totalDebits).toBe(20500n);
    expect(r.closing).toBe(1000n + r.totalCredits - r.totalDebits);
  });
});
