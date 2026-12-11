import type {
  AllocationMethod,
  SkipReason,
  SplitDestinationType,
} from '../generated/prisma/enums.js';
import { compareRules } from '../split-rules/split-rule-rules.js';

/**
 * The split calculation (PROJECT.md §7). Pure: no database, no clock, no
 * provider. Execution (ledger postings, transfers) wraps it.
 *
 * Rules:
 * - only the rules passed in are evaluated (the caller passes ACTIVE rules);
 *   order is priority ascending, ties by earlier createdAt, then id;
 * - percentage amount = floor(base × bps / 10000): always rounded down, and the
 *   base never shrinks as rules execute;
 * - each rule is checked against the funds left after the rules before it;
 *   a rule that cannot be fully funded is skipped, never partly paid, and
 *   evaluation continues with the next rule;
 * - a beneficiary rule also needs the estimated transfer fee to fit, the user
 *   to be allowed external transfers, and the amount to fit the single and the
 *   remaining daily transfer limits;
 * - whatever is not allocated stays in the salary balance.
 */

export interface SplitRuleInput {
  id: string;
  priority: number;
  createdAt: Date;
  destinationType: SplitDestinationType;
  method: AllocationMethod;
  fixedAmount: bigint | null;
  percentageBps: number | null;
  /** False when the wallet was archived or the beneficiary removed. */
  destinationAvailable: boolean;
}

export interface SplitContext {
  /** Percentage base in kobo. */
  baseKobo: bigint;
  /** Funds the rules may draw from, in kobo. */
  availableKobo: bigint;
  /** Fee reserved on top of each beneficiary transfer. */
  transferFeeKobo: bigint;
  /** Whether the user may send money to external accounts (TIER_2). */
  canTransfer: boolean;
  singleTransferLimitKobo: bigint;
  /** Daily outgoing limit minus what was already sent today. */
  dailyRemainingKobo: bigint;
}

export interface PlannedAllocation {
  ruleId: string;
  /** What the rule asks for. */
  requested: bigint;
  /** Requested amount when allocated, 0 when skipped. */
  amount: bigint;
  /** Fee reserved for a beneficiary transfer (0 for wallets and skips). */
  fee: bigint;
  /** Funds left when this rule was evaluated. */
  availableBefore: bigint;
  outcome: 'ALLOCATE' | 'SKIP';
  skipReason: SkipReason | null;
}

export interface SplitPlan {
  allocations: PlannedAllocation[];
  totalToWallets: bigint;
  totalToBeneficiaries: bigint;
  totalFees: bigint;
  /** Stays in the salary balance. */
  remaining: bigint;
}

/** floor(base × bps / 10000). BigInt division truncates, which is floor for non-negative values. */
export function percentageOf(baseKobo: bigint, bps: number): bigint {
  if (baseKobo < 0n) throw new Error('base must not be negative');
  return (baseKobo * BigInt(bps)) / 10_000n;
}

export function requestedAmount(
  rule: SplitRuleInput,
  baseKobo: bigint,
): bigint {
  if (rule.method === 'FIXED') return rule.fixedAmount ?? 0n;
  return percentageOf(baseKobo, rule.percentageBps ?? 0);
}

export function calculateSplit(
  rules: SplitRuleInput[],
  ctx: SplitContext,
): SplitPlan {
  if (ctx.availableKobo < 0n || ctx.baseKobo < 0n)
    throw new Error('amounts must not be negative');

  let available = ctx.availableKobo;
  let dailyRemaining = ctx.dailyRemainingKobo;
  const plan: SplitPlan = {
    allocations: [],
    totalToWallets: 0n,
    totalToBeneficiaries: 0n,
    totalFees: 0n,
    remaining: 0n,
  };

  for (const rule of [...rules].sort(compareRules)) {
    const requested = requestedAmount(rule, ctx.baseKobo);
    const isTransfer = rule.destinationType === 'BENEFICIARY';
    const fee = isTransfer ? ctx.transferFeeKobo : 0n;
    const base = {
      ruleId: rule.id,
      requested,
      availableBefore: available,
    };
    const skip = (reason: SkipReason): void => {
      plan.allocations.push({
        ...base,
        amount: 0n,
        fee: 0n,
        outcome: 'SKIP',
        skipReason: reason,
      });
    };

    if (!rule.destinationAvailable) {
      skip('DESTINATION_REMOVED');
      continue;
    }
    if (requested <= 0n) {
      skip('ZERO_AMOUNT');
      continue;
    }
    if (isTransfer && !ctx.canTransfer) {
      skip('INELIGIBLE');
      continue;
    }
    if (
      isTransfer &&
      (requested > ctx.singleTransferLimitKobo || requested > dailyRemaining)
    ) {
      skip('LIMIT_EXCEEDED');
      continue;
    }
    if (requested + fee > available) {
      skip('INSUFFICIENT_FUNDS');
      continue;
    }

    available -= requested + fee;
    if (isTransfer) {
      dailyRemaining -= requested;
      plan.totalToBeneficiaries += requested;
      plan.totalFees += fee;
    } else {
      plan.totalToWallets += requested;
    }
    plan.allocations.push({
      ...base,
      amount: requested,
      fee,
      outcome: 'ALLOCATE',
      skipReason: null,
    });
  }

  plan.remaining = available;
  return plan;
}
