import { describe, expect, it } from 'vitest';
import { formatNaira, payCycleOf, startOfLagosDay } from './money.js';

describe('money helpers', () => {
  it('formats kobo exactly', () => {
    expect(formatNaira(60_000_000n)).toBe('₦600,000.00');
    expect(formatNaira(5n)).toBe('₦0.05');
    expect(formatNaira(123_456_789_01n)).toBe('₦123,456,789.01');
    expect(formatNaira(-150n)).toBe('-₦1.50');
  });

  it('uses the Lagos calendar month for the pay cycle', () => {
    expect(payCycleOf(new Date('2026-12-11T10:00:00Z'))).toBe('2026-12');
    // 23:30 UTC on 30 Nov is already 1 Dec in Lagos.
    expect(payCycleOf(new Date('2026-11-30T23:30:00Z'))).toBe('2026-12');
  });
});

describe('startOfLagosDay', () => {
  it('is 23:00 UTC the previous day', () => {
    expect(
      startOfLagosDay(new Date('2026-12-11T10:00:00Z')).toISOString(),
    ).toBe('2026-12-10T23:00:00.000Z');
  });
  it('rolls over at Lagos midnight, not UTC midnight', () => {
    expect(
      startOfLagosDay(new Date('2026-12-11T23:30:00Z')).toISOString(),
    ).toBe('2026-12-11T23:00:00.000Z');
    expect(
      startOfLagosDay(new Date('2026-12-11T22:59:59Z')).toISOString(),
    ).toBe('2026-12-10T23:00:00.000Z');
  });
});
