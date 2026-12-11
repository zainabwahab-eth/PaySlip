import { describe, expect, it } from 'vitest';
import { nextExpectedSalaryDate } from './salary-date.js';

/** Noon in Lagos (UTC+1) on the given date. */
const lagos = (date: string) => new Date(`${date}T11:00:00Z`);

describe('next expected salary date', () => {
  it('uses this month when the day is still ahead, including today', () => {
    expect(nextExpectedSalaryDate(25, lagos('2026-12-11'))).toBe('2026-12-25');
    expect(nextExpectedSalaryDate(11, lagos('2026-12-11'))).toBe('2026-12-11');
  });

  it('rolls into next month (and next year) once the day has passed', () => {
    expect(nextExpectedSalaryDate(10, lagos('2026-12-11'))).toBe('2027-01-10');
    expect(nextExpectedSalaryDate(5, lagos('2026-06-20'))).toBe('2026-07-05');
  });

  it('falls back to the last day of shorter months', () => {
    expect(nextExpectedSalaryDate(31, lagos('2027-02-01'))).toBe('2027-02-28');
    expect(nextExpectedSalaryDate(31, lagos('2028-02-01'))).toBe('2028-02-29');
    expect(nextExpectedSalaryDate(31, lagos('2027-01-31'))).toBe('2027-01-31');
    expect(nextExpectedSalaryDate(30, lagos('2027-01-31'))).toBe('2027-02-28');
    expect(nextExpectedSalaryDate(31, lagos('2026-04-15'))).toBe('2026-04-30');
  });

  it('decides "today" in Lagos time, not UTC', () => {
    // 23:30 UTC on 10 Dec is already 00:30 on 11 Dec in Lagos.
    expect(nextExpectedSalaryDate(10, new Date('2026-12-10T23:30:00Z'))).toBe(
      '2027-01-10',
    );
  });
});
