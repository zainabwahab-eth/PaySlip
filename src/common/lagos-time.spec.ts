import { describe, expect, it } from 'vitest';
import {
  endOfLagosDate,
  formatLagosDateTime,
  lagosDate,
  startOfLagosDate,
  startOfLagosMonth,
} from './lagos-time.js';

describe('Lagos time helpers', () => {
  it('a Lagos day starts at 23:00 UTC the day before', () => {
    expect(startOfLagosDate('2026-12-11').toISOString()).toBe(
      '2026-12-10T23:00:00.000Z',
    );
    expect(endOfLagosDate('2026-12-31').toISOString()).toBe(
      '2026-12-31T23:00:00.000Z',
    );
  });

  it('dates an instant in Lagos, not UTC', () => {
    expect(lagosDate(new Date('2026-12-10T23:30:00Z'))).toBe('2026-12-11');
    expect(lagosDate(new Date('2026-12-10T22:59:59Z'))).toBe('2026-12-10');
  });

  it('month starts, including across a year boundary', () => {
    const now = new Date('2026-12-31T23:30:00Z'); // 1 Jan 2027 in Lagos
    expect(startOfLagosMonth(now).toISOString()).toBe(
      '2026-12-31T23:00:00.000Z',
    );
    expect(startOfLagosMonth(now, 1).toISOString()).toBe(
      '2026-11-30T23:00:00.000Z',
    );
    expect(
      startOfLagosMonth(new Date('2026-03-15T12:00:00Z'), 5).toISOString(),
    ).toBe('2025-09-30T23:00:00.000Z');
  });

  it('formats with WAT', () => {
    expect(formatLagosDateTime(new Date('2026-12-11T13:05:00Z'))).toBe(
      '11 Dec 2026, 14:05 WAT',
    );
  });
});
