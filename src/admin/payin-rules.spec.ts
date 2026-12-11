import { describe, expect, it } from 'vitest';
import {
  notSplitText,
  payinEligibility,
  payinOverallStatus,
} from './payin-rules.js';

const ok = {
  role: 'USER' as const,
  emailVerifiedAt: new Date(),
  kycStatus: 'APPROVED' as const,
  tier: 'TIER_2' as const,
  salaryAccountStatus: 'ACTIVE' as const,
};

describe('pay-in eligibility', () => {
  it('a verified user with an active salary account is eligible', () => {
    expect(payinEligibility(ok)).toEqual({
      eligible: true,
      reason: null,
      reasonText: null,
    });
  });

  it('says why a user is not eligible', () => {
    expect(payinEligibility({ ...ok, role: 'ADMIN' }).reason).toBe(
      'not_a_customer',
    );
    expect(payinEligibility({ ...ok, emailVerifiedAt: null }).reason).toBe(
      'email_not_verified',
    );
    expect(
      payinEligibility({ ...ok, kycStatus: 'IN_PROGRESS', tier: 'TIER_1' })
        .reason,
    ).toBe('identity_not_verified');
    expect(payinEligibility({ ...ok, salaryAccountStatus: null }).reason).toBe(
      'no_salary_account',
    );
    const pending = payinEligibility({ ...ok, salaryAccountStatus: 'PENDING' });
    expect(pending).toMatchObject({
      eligible: false,
      reason: 'salary_account_not_active',
    });
    expect(pending.reasonText).toMatch(/not active/);
  });
});

describe('pay-in overall status', () => {
  const none = { payment: null, execution: null };

  it('never reports success before the credit is confirmed', () => {
    expect(payinOverallStatus({ status: 'SUBMITTING', ...none })).toBe(
      'AWAITING_PROVIDER',
    );
    expect(payinOverallStatus({ status: 'SUBMITTED', ...none })).toBe(
      'AWAITING_CONFIRMATION',
    );
    expect(payinOverallStatus({ status: 'FAILED', ...none })).toBe(
      'PAYIN_FAILED',
    );
  });

  it('follows the split once confirmed', () => {
    const confirmed = { status: 'CONFIRMED' as const };
    expect(
      payinOverallStatus({
        ...confirmed,
        payment: { status: 'RECEIVED' },
        execution: null,
      }),
    ).toBe('SPLITTING');
    expect(
      payinOverallStatus({
        ...confirmed,
        payment: { status: 'PROCESSED' },
        execution: { status: 'PENDING' },
      }),
    ).toBe('SPLIT_PENDING');
    expect(
      payinOverallStatus({
        ...confirmed,
        payment: { status: 'PROCESSED' },
        execution: { status: 'SUCCESSFUL' },
      }),
    ).toBe('SUCCESSFUL');
    expect(
      payinOverallStatus({
        ...confirmed,
        payment: { status: 'PROCESSED' },
        execution: { status: 'FAILED' },
      }),
    ).toBe('SPLIT_FAILED');
    expect(
      payinOverallStatus({
        ...confirmed,
        payment: { status: 'PROCESSED' },
        execution: null,
      }),
    ).toBe('NOT_SPLIT');
  });

  it('explains a salary that was not split', () => {
    expect(notSplitText('cycle_already_split')).toMatch(/one per pay cycle/);
    expect(notSplitText(null)).toBeNull();
  });
});
