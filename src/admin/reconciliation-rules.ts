/**
 * Comparing one customer's ledger with their HePaid wallet. The ledger total
 * (unallocated salary + wallets + money held for transfers) must equal the
 * wallet's balance (available + in transit). A difference is expected only
 * while something is in flight: a transfer the bank has not settled yet, or a
 * credit HePaid shows that the poller has not booked yet.
 */
export type AccountReconStatus =
  'MATCH' | 'IN_FLIGHT' | 'MISMATCH' | 'UNREACHABLE';

export interface AccountReconInput {
  ledgerTotal: bigint;
  /** Null when HePaid could not be asked or has no balance for the wallet. */
  provider: { available: bigint; inTransit: bigint } | null;
  /** Transfers not final yet (QUEUED, SUBMITTED). */
  openTransfers: number;
}

export interface AccountReconResult {
  status: AccountReconStatus;
  providerTotal: bigint | null;
  /** HePaid total minus ledger total; positive = HePaid holds more. */
  difference: bigint | null;
  explanation: string;
}

export function reconcileAccount(i: AccountReconInput): AccountReconResult {
  if (!i.provider) {
    return {
      status: 'UNREACHABLE',
      providerTotal: null,
      difference: null,
      explanation:
        'HePaid did not return a balance for this wallet; try again.',
    };
  }
  const providerTotal = i.provider.available + i.provider.inTransit;
  const difference = providerTotal - i.ledgerTotal;
  if (difference === 0n) {
    return {
      status: 'MATCH',
      providerTotal,
      difference,
      explanation: 'The ledger equals the HePaid wallet balance.',
    };
  }
  if (i.openTransfers > 0) {
    return {
      status: 'IN_FLIGHT',
      providerTotal,
      difference,
      explanation: `${i.openTransfers} transfer(s) not settled yet; the balances agree once they settle and the reconcile job runs.`,
    };
  }
  return {
    status: 'MISMATCH',
    providerTotal,
    difference,
    explanation:
      difference > 0n
        ? 'HePaid holds more than the ledger: a credit not booked yet (the poller runs every minute) or money that never went through PaySplit. Check again after the next tick; if it stays, investigate.'
        : 'The ledger holds more than HePaid: money left the wallet without a ledger posting. Investigate.',
  };
}

export type ReconOverall = 'BALANCED' | 'IN_FLIGHT' | 'MISMATCH' | 'INCOMPLETE';

/** One status for the whole check: any ledger fault or mismatch wins, then gaps, then money in flight. */
export function overallStatus(input: {
  unbalancedPostings: number;
  cachedBalanceDrift: number;
  clearingMatchesUsers: boolean;
  accounts: AccountReconStatus[];
}): ReconOverall {
  if (
    input.unbalancedPostings > 0 ||
    input.cachedBalanceDrift > 0 ||
    !input.clearingMatchesUsers ||
    input.accounts.includes('MISMATCH')
  )
    return 'MISMATCH';
  if (input.accounts.includes('UNREACHABLE')) return 'INCOMPLETE';
  if (input.accounts.includes('IN_FLIGHT')) return 'IN_FLIGHT';
  return 'BALANCED';
}
