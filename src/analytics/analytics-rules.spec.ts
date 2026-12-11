import { describe, expect, it } from 'vitest';
import { percentChange, percentOf, previousPeriod } from './analytics-rules.js';

describe('analytics rules', () => {
  it('percentOf rounds down and is 0 for an empty whole', () => {
    expect(percentOf(612_500n, 850_000n)).toBe(72);
    expect(percentOf(1n, 0n)).toBe(0);
  });

  it('percentChange has one decimal and is null without a previous value', () => {
    expect(percentChange(1180n, 1000n)).toBe(18);
    expect(percentChange(975n, 1000n)).toBe(-2.5);
    expect(percentChange(5n, 0n)).toBeNull();
  });

  it('previousPeriod is the same length, just before', () => {
    expect(previousPeriod('2026-12-01', '2026-12-09')).toEqual({
      from: '2026-11-22',
      to: '2026-11-30',
    });
    expect(previousPeriod('2026-07-01', '2026-12-31')).toEqual({
      from: '2025-12-29',
      to: '2026-06-30',
    });
  });
});
