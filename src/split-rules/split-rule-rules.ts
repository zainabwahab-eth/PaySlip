import type {
  AllocationMethod,
  SplitDestinationType,
  SplitRuleStatus,
  Tier,
} from '../generated/prisma/enums.js';

/** Largest amount a fixed rule or a wallet target may hold: ₦1,000,000,000. */
export const MAX_AMOUNT_KOBO = 100_000_000_000n;
export const MIN_FIXED_AMOUNT_KOBO = 100n; // ₦1
export const MIN_PRIORITY = 1;
export const MAX_PRIORITY = 10;
export const MAX_BPS = 10_000;

export interface AllocationInput {
  method: AllocationMethod;
  fixedAmount?: bigint | null;
  percentageBps?: number | null;
}

/**
 * Checks an allocation's method and value. Returns validation messages per
 * field (empty when valid). Exactly one value must be given, matching the method.
 */
export function validateAllocation(
  input: AllocationInput,
): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, msg: string) => (errors[field] ??= []).push(msg);
  const hasFixed =
    input.fixedAmount !== undefined && input.fixedAmount !== null;
  const hasBps =
    input.percentageBps !== undefined && input.percentageBps !== null;

  if (input.method === 'FIXED') {
    if (!hasFixed)
      add('fixedAmount', 'fixedAmount is required for FIXED rules');
    else if (
      input.fixedAmount! < MIN_FIXED_AMOUNT_KOBO ||
      input.fixedAmount! > MAX_AMOUNT_KOBO
    )
      add(
        'fixedAmount',
        `fixedAmount must be between ${MIN_FIXED_AMOUNT_KOBO} and ${MAX_AMOUNT_KOBO} kobo`,
      );
    if (hasBps)
      add('percentageBps', 'percentageBps must not be set for FIXED rules');
  } else {
    if (!hasBps)
      add('percentageBps', 'percentageBps is required for PERCENTAGE rules');
    else if (
      !Number.isInteger(input.percentageBps) ||
      input.percentageBps! < 1 ||
      input.percentageBps! > MAX_BPS
    )
      add(
        'percentageBps',
        'percentageBps must be a whole number from 1 to 10000 (10000 = 100%)',
      );
    if (hasFixed)
      add('fixedAmount', 'fixedAmount must not be set for PERCENTAGE rules');
  }
  return errors;
}

/** Execution order: priority ascending (1 first), ties by earlier createdAt, then id for stability. */
export function compareRules(
  a: { priority: number; createdAt: Date; id: string },
  b: { priority: number; createdAt: Date; id: string },
): number {
  return (
    a.priority - b.priority ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export type RuleBlocker =
  | 'draft'
  | 'paused'
  | 'kyc_required'
  | 'destination_removed'
  | 'over_single_transfer_limit';

export interface RuleState {
  status: SplitRuleStatus;
  destinationType: SplitDestinationType;
  method: AllocationMethod;
  fixedAmount: bigint | null;
  /** The destination wallet is archived or the beneficiary deleted. */
  destinationRemoved: boolean;
}

/**
 * Why a rule would not run on the next salary, so a rule is never shown as
 * fully operational when it is not (PRD FR-17). Funds-related skips depend on
 * the salary amount and are reported per execution instead.
 */
export function ruleBlockers(
  rule: RuleState,
  userTier: Tier,
  singleTransferLimitKobo: bigint,
): RuleBlocker[] {
  const out: RuleBlocker[] = [];
  if (rule.status === 'DRAFT') out.push('draft');
  if (rule.status === 'PAUSED') out.push('paused');
  if (userTier !== 'TIER_2') out.push('kyc_required');
  if (rule.destinationRemoved) out.push('destination_removed');
  if (
    rule.destinationType === 'BENEFICIARY' &&
    rule.method === 'FIXED' &&
    rule.fixedAmount !== null &&
    rule.fixedAmount > singleTransferLimitKobo
  )
    out.push('over_single_transfer_limit');
  return out;
}

export type RuleAction = 'activate' | 'pause' | 'resume';

/**
 * Status moves for the rule lifecycle. Returns the new status, `same` when
 * the rule is already there (the call is a harmless repeat), or `invalid`.
 */
export function nextRuleStatus(
  current: SplitRuleStatus,
  action: RuleAction,
): SplitRuleStatus | 'same' | 'invalid' {
  switch (action) {
    case 'activate':
      return current === 'DRAFT'
        ? 'ACTIVE'
        : current === 'ACTIVE'
          ? 'same'
          : 'invalid';
    case 'pause':
      return current === 'ACTIVE'
        ? 'PAUSED'
        : current === 'PAUSED'
          ? 'same'
          : 'invalid';
    case 'resume':
      return current === 'PAUSED'
        ? 'ACTIVE'
        : current === 'ACTIVE'
          ? 'same'
          : 'invalid';
  }
}
