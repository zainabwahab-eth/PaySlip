import { describe, expect, it } from 'vitest';
import { toOnboarding } from './users.service.js';

const none = {
  identityVerified: false,
  salaryIncome: false,
  wallet: false,
  beneficiary: false,
  rule: false,
};

describe('toOnboarding', () => {
  it('a new user: step 1 done, KYC next', () => {
    const o = toOnboarding(none);
    expect(o.percent).toBe(33);
    expect(o.nextStep).toBe('IDENTITY_VERIFICATION');
    expect(o.steps.map((s) => s.done)).toEqual([true, false, false]);
    expect(o.checklist).toHaveLength(4);
  });

  it('verified with half the checklist: setup next', () => {
    const o = toOnboarding({
      ...none,
      identityVerified: true,
      wallet: true,
      rule: true,
    });
    expect(o.percent).toBe(83);
    expect(o.nextStep).toBe('SETUP_CHECKLIST');
    expect(o.steps[2].done).toBe(false);
  });

  it('everything done: 100% and no next step', () => {
    const o = toOnboarding({
      identityVerified: true,
      salaryIncome: true,
      wallet: true,
      beneficiary: true,
      rule: true,
    });
    expect(o).toMatchObject({ percent: 100, complete: true, nextStep: null });
  });
});
