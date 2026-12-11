import type {
  AllocationStatus,
  SplitExecutionStatus,
} from '../generated/prisma/enums.js';

/**
 * Overall status of a split execution from its allocations (PROJECT.md §7):
 * - PENDING while any transfer is still awaiting confirmation;
 * - SUCCESSFUL when every allocation succeeded;
 * - PARTIALLY_COMPLETED when at least one succeeded and another was skipped,
 *   failed or reversed;
 * - FAILED when none succeeded.
 * Recomputed whenever an allocation settles.
 */
export function executionStatus(
  allocations: readonly AllocationStatus[],
): SplitExecutionStatus {
  if (allocations.includes('PENDING')) return 'PENDING';
  const succeeded = allocations.filter((s) => s === 'SUCCESSFUL').length;
  if (succeeded > 0 && succeeded === allocations.length) return 'SUCCESSFUL';
  if (succeeded > 0) return 'PARTIALLY_COMPLETED';
  return 'FAILED';
}

export const FINAL_EXECUTION_STATUSES: readonly SplitExecutionStatus[] = [
  'SUCCESSFUL',
  'PARTIALLY_COMPLETED',
  'FAILED',
];
