import { describe, expect, it } from 'vitest';
import {
  computeTier,
  duplicateCheckApplies,
  evaluateFaceMatch,
  evaluateLiveness,
  nextStep,
  statusAfterLivenessFailure,
} from './kyc-rules.js';

const t = { livenessMinProbability: 90, faceMatchMinConfidence: 90 };
const live = {
  livenessCheck: true,
  probability: 98,
  faceDetected: true,
  multipleFaces: false,
};
const SANDBOX = 'https://sandbox.dojah.io';

describe('liveness and face match rules', () => {
  it('passes the canned sandbox answers', () => {
    expect(evaluateLiveness(live, t)).toBeNull();
    expect(evaluateFaceMatch({ match: true, confidence: 99.9 }, t)).toBeNull();
  });

  it('fails on no face, several faces, or a weak liveness score even if the provider says live', () => {
    expect(evaluateLiveness({ ...live, faceDetected: false }, t)).toBe(
      'no_face',
    );
    expect(evaluateLiveness({ ...live, multipleFaces: true }, t)).toBe(
      'multiple_faces',
    );
    expect(evaluateLiveness({ ...live, probability: 89.9 }, t)).toBe(
      'not_live',
    );
    expect(evaluateLiveness({ ...live, probability: null }, t)).toBe(
      'not_live',
    );
    expect(evaluateLiveness({ ...live, livenessCheck: false }, t)).toBe(
      'not_live',
    );
  });

  it('requires both the match flag and our confidence threshold', () => {
    expect(evaluateFaceMatch({ match: true, confidence: 80 }, t)).toBe(
      'face_mismatch',
    );
    expect(evaluateFaceMatch({ match: false, confidence: 99 }, t)).toBe(
      'face_mismatch',
    );
  });

  it('rejects after the last allowed attempt', () => {
    expect(statusAfterLivenessFailure(4, 5)).toBe('ACTION_REQUIRED');
    expect(statusAfterLivenessFailure(5, 5)).toBe('REJECTED');
  });
});

describe('tiers', () => {
  it('maps KYC progress to tiers', () => {
    expect(computeTier(null)).toBe('TIER_0');
    expect(
      computeTier({
        status: 'ACTION_REQUIRED',
        identityStatus: 'FAILED',
        livenessStatus: 'PENDING',
      }),
    ).toBe('TIER_0');
    expect(
      computeTier({
        status: 'IN_PROGRESS',
        identityStatus: 'PASSED',
        livenessStatus: 'PENDING',
      }),
    ).toBe('TIER_1');
    expect(
      computeTier({
        status: 'ACTION_REQUIRED',
        identityStatus: 'PASSED',
        livenessStatus: 'FAILED',
      }),
    ).toBe('TIER_1');
    expect(
      computeTier({
        status: 'APPROVED',
        identityStatus: 'PASSED',
        livenessStatus: 'PASSED',
      }),
    ).toBe('TIER_2');
  });
});

describe('next step', () => {
  const ng = { country: 'NG', phone: '+2348031234567' };
  it('walks the flow in order and resumes where the user stopped', () => {
    expect(nextStep({ country: null, phone: null }, null)).toBe(
      'complete_profile',
    );
    expect(nextStep({ country: 'GB', phone: '+447911123456' }, null)).toBe(
      'country_not_supported',
    );
    expect(nextStep(ng, null)).toBe('submit_identity');
    expect(
      nextStep(ng, {
        status: 'ACTION_REQUIRED',
        identityStatus: 'FAILED',
        livenessStatus: 'PENDING',
      }),
    ).toBe('submit_identity');
    expect(
      nextStep(ng, {
        status: 'IN_PROGRESS',
        identityStatus: 'PASSED',
        livenessStatus: 'PENDING',
      }),
    ).toBe('submit_liveness');
    expect(
      nextStep(ng, {
        status: 'REJECTED',
        identityStatus: 'PASSED',
        livenessStatus: 'FAILED',
      }),
    ).toBe('contact_support');
    expect(
      nextStep(ng, {
        status: 'APPROVED',
        identityStatus: 'PASSED',
        livenessStatus: 'PASSED',
      }),
    ).toBe('none');
  });
});

describe('duplicate identity rule', () => {
  it('exempts only the published sandbox numbers, only on the sandbox', () => {
    expect(duplicateCheckApplies('NIN', '70123456789', SANDBOX)).toBe(false);
    expect(duplicateCheckApplies('BVN', '22222222222', SANDBOX)).toBe(false);
    expect(duplicateCheckApplies('BVN', '70123456789', SANDBOX)).toBe(true);
    expect(duplicateCheckApplies('NIN', '12345678901', SANDBOX)).toBe(true);
    expect(
      duplicateCheckApplies('NIN', '70123456789', 'https://api.dojah.io'),
    ).toBe(true);
  });
});
