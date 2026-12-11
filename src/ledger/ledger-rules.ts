import type { LedgerAccountType } from '../generated/prisma/enums.js';

export interface EntryInput {
  accountId: string;
  /** Signed kobo: positive increases the account, negative decreases it. */
  amount: bigint;
}

export class LedgerInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerInvariantError';
  }
}

/** A user balance would go below zero. Callers turn this into `insufficient_funds`. */
export class InsufficientBalanceError extends Error {
  constructor(
    readonly accountId: string,
    readonly available: bigint,
    readonly requested: bigint,
  ) {
    super('Insufficient balance');
    this.name = 'InsufficientBalanceError';
  }
}

/** Invariant 1: at least two non-zero entries on distinct accounts that sum to zero. */
export function assertBalanced(entries: EntryInput[]): void {
  if (entries.length < 2)
    throw new LedgerInvariantError('A posting needs at least two entries');
  const seen = new Set<string>();
  let sum = 0n;
  for (const e of entries) {
    if (typeof e.amount !== 'bigint')
      throw new LedgerInvariantError('Amounts must be bigint kobo');
    if (e.amount === 0n)
      throw new LedgerInvariantError('Entries must be non-zero');
    if (seen.has(e.accountId))
      throw new LedgerInvariantError('One entry per account per posting');
    seen.add(e.accountId);
    sum += e.amount;
  }
  if (sum !== 0n)
    throw new LedgerInvariantError(`Posting does not balance (sum ${sum})`);
}

/** Only the system clearing account may be negative (it mirrors provider funds). */
export function mayGoNegative(type: LedgerAccountType): boolean {
  return type === 'PROVIDER_CLEARING';
}

/**
 * Invariant 2: applies the entries to current balances and returns the new
 * ones, or throws InsufficientBalanceError for the first user account that
 * would go below zero.
 */
export function applyEntries(
  accounts: Map<string, { type: LedgerAccountType; balance: bigint }>,
  entries: EntryInput[],
): Map<string, bigint> {
  const next = new Map<string, bigint>();
  for (const e of entries) {
    const account = accounts.get(e.accountId);
    if (!account)
      throw new LedgerInvariantError(`Unknown ledger account ${e.accountId}`);
    const balance = account.balance + e.amount;
    if (balance < 0n && !mayGoNegative(account.type)) {
      throw new InsufficientBalanceError(
        e.accountId,
        account.balance,
        -e.amount,
      );
    }
    next.set(e.accountId, balance);
  }
  return next;
}
