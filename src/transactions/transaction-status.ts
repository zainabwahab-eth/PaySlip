import type { TransactionStatus } from '../generated/prisma/enums.js';

export const FINAL_STATUSES: readonly TransactionStatus[] = [
  'SUCCESSFUL',
  'FAILED',
  'REVERSED',
];

/**
 * Allowed status moves. Statuses never go backwards; the only move out of a
 * final status is SUCCESSFUL → REVERSED (the bank sent the money back later).
 */
const ALLOWED: Record<TransactionStatus, readonly TransactionStatus[]> = {
  PENDING: ['PROCESSING', 'SUCCESSFUL', 'FAILED'],
  PROCESSING: ['SUCCESSFUL', 'FAILED'],
  SUCCESSFUL: ['REVERSED'],
  FAILED: [],
  REVERSED: [],
};

export function canTransition(
  from: TransactionStatus,
  to: TransactionStatus,
): boolean {
  return ALLOWED[from].includes(to);
}

/** Statuses a row may be in for a move to `to` to be allowed. */
export function allowedFrom(to: TransactionStatus): TransactionStatus[] {
  return (Object.keys(ALLOWED) as TransactionStatus[]).filter((from) =>
    ALLOWED[from].includes(to),
  );
}
