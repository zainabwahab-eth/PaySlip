import { describe, expect, it } from 'vitest';
import {
  lastMonths,
  monthFlows,
  periodsBetween,
  type FlowRow,
} from './money-flow.js';

describe('dashboard money flow', () => {
  it('lists months across a year boundary', () => {
    expect(lastMonths('2027-02', 4)).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
  });

  it('counts completed movements only, never allocations as income', () => {
    const rows: FlowRow[] = [
      {
        month: '2026-12',
        kind: 'SALARY_IN',
        accountType: 'USER_SALARY',
        amount: 50000000n,
      },
      {
        month: '2026-12',
        kind: 'WALLET_ALLOCATION',
        accountType: 'USER_SALARY',
        amount: -10000000n,
      },
      {
        month: '2026-12',
        kind: 'WALLET_ALLOCATION',
        accountType: 'USER_WALLET',
        amount: 10000000n,
      },
      // reserve (in transit) is not "sent"
      {
        month: '2026-12',
        kind: 'TRANSFER_RESERVE',
        accountType: 'USER_SALARY',
        amount: -20005000n,
      },
      {
        month: '2026-12',
        kind: 'TRANSFER_RESERVE',
        accountType: 'USER_PAYOUT_PENDING',
        amount: 20005000n,
      },
      {
        month: '2026-12',
        kind: 'TRANSFER_SETTLE',
        accountType: 'USER_PAYOUT_PENDING',
        amount: -15000000n,
      },
      {
        month: '2026-12',
        kind: 'FEE',
        accountType: 'USER_PAYOUT_PENDING',
        amount: -2500n,
      },
      {
        month: '2026-12',
        kind: 'TRANSFER_REVERSAL',
        accountType: 'USER_SALARY',
        amount: 15000000n,
      },
      {
        month: '2026-10',
        kind: 'SALARY_IN',
        accountType: 'USER_SALARY',
        amount: 1n,
      },
    ];
    const [nov, dec] = monthFlows(rows, ['2026-11', '2026-12']);
    expect(nov.salaryReceived).toBe(0n);
    expect(dec).toEqual({
      month: '2026-12',
      salaryReceived: 50000000n,
      toWallets: 10000000n,
      fromWallets: 0n,
      toBeneficiaries: 15000000n,
      fees: 2500n,
      returned: 15000000n,
    });
  });
});

describe('periodsBetween', () => {
  it('lists days inclusive, across a month end', () => {
    expect(periodsBetween('2026-11-29', '2026-12-02', 'day')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
    expect(periodsBetween('2026-12-11', '2026-12-11', 'day')).toEqual([
      '2026-12-11',
    ]);
  });

  it('lists months inclusive, across a year end', () => {
    expect(periodsBetween('2026-11-15', '2027-02-01', 'month')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
  });

  it('is empty when from is after to', () => {
    expect(periodsBetween('2026-12-02', '2026-12-01', 'day')).toEqual([]);
    expect(periodsBetween('2027-01-01', '2026-12-31', 'month')).toEqual([]);
  });
});
