import type {
  TransactionStatus,
  TransactionType,
} from '../generated/prisma/enums.js';
import type { Direction, Group } from './transaction.dto.js';

/** Which way money moved from the user's point of view. Wallet moves stay inside PaySplit. */
export function directionOf(type: TransactionType): Direction {
  switch (type) {
    case 'SALARY_IN':
    case 'REVERSAL':
      return 'IN';
    case 'BENEFICIARY_TRANSFER':
    case 'FEE':
      return 'OUT';
    case 'WALLET_ALLOCATION':
    case 'WALLET_TO_SALARY':
      return 'INTERNAL';
  }
}

/** Types behind the history screen's Wallets and Transfers tabs. */
export const TYPES_BY_GROUP: Record<
  Exclude<Group, 'all'>,
  TransactionType[]
> = {
  wallets: ['WALLET_ALLOCATION', 'WALLET_TO_SALARY'],
  // Transfers with their fees and the bank's returns.
  transfers: ['BENEFICIARY_TRANSFER', 'FEE', 'REVERSAL'],
};

export const TYPES_BY_DIRECTION: Record<Direction, TransactionType[]> = {
  IN: ['SALARY_IN', 'REVERSAL'],
  OUT: ['BENEFICIARY_TRANSFER', 'FEE'],
  INTERNAL: ['WALLET_ALLOCATION', 'WALLET_TO_SALARY'],
};

/** Words for people. An unknown outcome reads as in progress, never as failed. */
export function statusLabel(status: TransactionStatus): string {
  return {
    PENDING: 'Pending',
    PROCESSING: 'Processing',
    SUCCESSFUL: 'Successful',
    FAILED: 'Failed',
    REVERSED: 'Returned',
  }[status];
}

export function receiptTitle(type: TransactionType): string {
  return {
    SALARY_IN: 'Salary receipt',
    WALLET_ALLOCATION: 'Wallet allocation receipt',
    BENEFICIARY_TRANSFER: 'Transfer receipt',
    WALLET_TO_SALARY: 'Wallet withdrawal receipt',
    FEE: 'Fee receipt',
    REVERSAL: 'Returned transfer receipt',
  }[type];
}

/** What happens next, for anything that is not simply complete. */
export function nextStep(
  type: TransactionType,
  status: TransactionStatus,
  uncertain: boolean,
): string | null {
  if (type !== 'BENEFICIARY_TRANSFER') return null;
  switch (status) {
    case 'PENDING':
      return 'The transfer is queued and will be sent to the bank shortly.';
    case 'PROCESSING':
      return uncertain
        ? 'We are confirming the outcome with the bank. The money is held for this transfer until we know; it will not be sent twice.'
        : 'The bank is processing the transfer. It usually completes within minutes; we will email you when it does.';
    case 'FAILED':
      return 'The money and the fee held for it are back in your salary balance. Check the beneficiary details, then use Run Now to try again.';
    case 'REVERSED':
      return 'The bank sent the money back. It is in your salary balance again; check the beneficiary details before the next split.';
    default:
      return null;
  }
}
