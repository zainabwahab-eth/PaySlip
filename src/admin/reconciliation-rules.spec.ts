import { overallStatus, reconcileAccount } from './reconciliation-rules.js';

describe('reconcileAccount', () => {
  it('matches when the ledger equals available + in transit', () => {
    const r = reconcileAccount({
      ledgerTotal: 150_000n,
      provider: { available: 120_000n, inTransit: 30_000n },
      openTransfers: 1,
    });
    expect(r).toMatchObject({
      status: 'MATCH',
      difference: 0n,
      providerTotal: 150_000n,
    });
  });

  it('a difference with an unsettled transfer is in flight, not a mismatch', () => {
    const r = reconcileAccount({
      ledgerTotal: 150_000n,
      provider: { available: 120_000n, inTransit: 0n },
      openTransfers: 1,
    });
    expect(r.status).toBe('IN_FLIGHT');
    expect(r.difference).toBe(-30_000n);
  });

  it('a difference with nothing in flight is a mismatch, signed HePaid minus ledger', () => {
    const more = reconcileAccount({
      ledgerTotal: 100n,
      provider: { available: 600n, inTransit: 0n },
      openTransfers: 0,
    });
    expect(more).toMatchObject({ status: 'MISMATCH', difference: 500n });
    expect(more.explanation).toMatch(/not booked yet/);
    const less = reconcileAccount({
      ledgerTotal: 600n,
      provider: { available: 100n, inTransit: 0n },
      openTransfers: 0,
    });
    expect(less).toMatchObject({ status: 'MISMATCH', difference: -500n });
  });

  it('no provider balance is unreachable, never a match', () => {
    expect(
      reconcileAccount({ ledgerTotal: 0n, provider: null, openTransfers: 0 }),
    ).toMatchObject({ status: 'UNREACHABLE', difference: null });
  });
});

describe('overallStatus', () => {
  const ok = {
    unbalancedPostings: 0,
    cachedBalanceDrift: 0,
    clearingMatchesUsers: true,
  };
  it('balanced only when every check passes', () => {
    expect(overallStatus({ ...ok, accounts: ['MATCH', 'MATCH'] })).toBe(
      'BALANCED',
    );
    expect(overallStatus({ ...ok, accounts: [] })).toBe('BALANCED');
  });
  it('ledger faults and mismatches win over everything else', () => {
    expect(overallStatus({ ...ok, unbalancedPostings: 1, accounts: [] })).toBe(
      'MISMATCH',
    );
    expect(overallStatus({ ...ok, cachedBalanceDrift: 1, accounts: [] })).toBe(
      'MISMATCH',
    );
    expect(
      overallStatus({ ...ok, clearingMatchesUsers: false, accounts: [] }),
    ).toBe('MISMATCH');
    expect(
      overallStatus({ ...ok, accounts: ['UNREACHABLE', 'MISMATCH'] }),
    ).toBe('MISMATCH');
  });
  it('then unreachable wallets, then money in flight', () => {
    expect(
      overallStatus({ ...ok, accounts: ['IN_FLIGHT', 'UNREACHABLE'] }),
    ).toBe('INCOMPLETE');
    expect(overallStatus({ ...ok, accounts: ['MATCH', 'IN_FLIGHT'] })).toBe(
      'IN_FLIGHT',
    );
  });
});
