import type {
  KycStatus,
  PayinStatus,
  SalaryAccountStatus,
  SalaryPaymentStatus,
  SplitExecutionStatus,
  Tier,
  UserRole,
} from '../generated/prisma/enums.js';

export type PayinBlocker =
  | 'not_a_customer'
  | 'email_not_verified'
  | 'identity_not_verified'
  | 'no_salary_account'
  | 'salary_account_not_active';

const BLOCKER_TEXT: Record<PayinBlocker, string> = {
  not_a_customer: 'Administrators cannot receive pay-ins.',
  email_not_verified: 'The user has not verified their email.',
  identity_not_verified:
    'The user has not completed identity verification (KYC).',
  no_salary_account: 'The user has no salary account yet.',
  salary_account_not_active: 'The salary account is not active yet.',
};

export interface EligibilityInput {
  role: UserRole;
  emailVerifiedAt: Date | null;
  kycStatus: KycStatus;
  tier: Tier;
  salaryAccountStatus: SalaryAccountStatus | null;
}

/**
 * PRD FR-30/FR-32: only verified users with a provisioned salary account can
 * receive an admin pay-in. The first failing condition is the reason.
 */
export function payinEligibility(u: EligibilityInput): {
  eligible: boolean;
  reason: PayinBlocker | null;
  reasonText: string | null;
} {
  const reason: PayinBlocker | null =
    u.role !== 'USER'
      ? 'not_a_customer'
      : !u.emailVerifiedAt
        ? 'email_not_verified'
        : u.kycStatus !== 'APPROVED' || u.tier !== 'TIER_2'
          ? 'identity_not_verified'
          : !u.salaryAccountStatus
            ? 'no_salary_account'
            : u.salaryAccountStatus !== 'ACTIVE'
              ? 'salary_account_not_active'
              : null;
  return {
    eligible: reason === null,
    reason,
    reasonText: reason ? BLOCKER_TEXT[reason] : null,
  };
}

export const PAYIN_OVERALL = [
  'AWAITING_PROVIDER',
  'PAYIN_FAILED',
  'AWAITING_CONFIRMATION',
  'SPLITTING',
  'SPLIT_PENDING',
  'SUCCESSFUL',
  'PARTIALLY_COMPLETED',
  'SPLIT_FAILED',
  'NOT_SPLIT',
] as const;
export type PayinOverall = (typeof PAYIN_OVERALL)[number];

/**
 * One status for a pay-in run, from the provider answer through intake to
 * the split. Success is only reported once the credit is confirmed and the
 * split's transfers are final (PRD FR-32: never imply success early).
 */
export function payinOverallStatus(r: {
  status: PayinStatus;
  payment: { status: SalaryPaymentStatus } | null;
  execution: { status: SplitExecutionStatus } | null;
}): PayinOverall {
  switch (r.status) {
    case 'SUBMITTING':
      return 'AWAITING_PROVIDER';
    case 'FAILED':
      return 'PAYIN_FAILED';
    case 'SUBMITTED':
      return 'AWAITING_CONFIRMATION';
  }
  if (r.execution) {
    switch (r.execution.status) {
      case 'PENDING':
        return 'SPLIT_PENDING';
      case 'SUCCESSFUL':
        return 'SUCCESSFUL';
      case 'PARTIALLY_COMPLETED':
        return 'PARTIALLY_COMPLETED';
      case 'FAILED':
        return 'SPLIT_FAILED';
    }
  }
  return r.payment?.status === 'PROCESSED' ? 'NOT_SPLIT' : 'SPLITTING';
}

const SKIP_TEXT: Record<string, string> = {
  cycle_already_split:
    'Not split: this user already had an automatic split this month (one per pay cycle). The money stays unallocated; the user can use Run Now.',
  no_active_rules: 'Not split: the user has no active split rules.',
  nothing_available: 'Not split: nothing was available to split.',
};

export function notSplitText(reason: string | null): string | null {
  return reason ? (SKIP_TEXT[reason] ?? `Not split: ${reason}.`) : null;
}
