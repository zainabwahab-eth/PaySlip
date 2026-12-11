/** Target progress as a whole percent (rounded down; may exceed 100). Null when no target. */
export function targetProgressPercent(
  balance: bigint,
  target: bigint | null,
): number | null {
  if (target === null || target <= 0n) return null;
  return Number((balance * 100n) / target);
}

/** What is still needed to reach the target (never negative). Null when no target. */
export function targetRemaining(
  balance: bigint,
  target: bigint | null,
): bigint | null {
  if (target === null) return null;
  return balance >= target ? 0n : target - balance;
}
