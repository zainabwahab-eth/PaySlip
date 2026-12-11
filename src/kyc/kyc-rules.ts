import type {
  IdType,
  KycStatus,
  KycStepStatus,
  Tier,
} from '../generated/prisma/enums.js';

/**
 * All KYC decisions in one place: how provider answers become step results,
 * how steps become the overall status, and how that becomes a tier and the
 * user's next step. Pure functions, unit-tested.
 */

/** Dojah's published sandbox identities. Every test user shares them. */
export const SANDBOX_TEST_IDS: Record<IdType, string> = {
  NIN: '70123456789',
  BVN: '22222222222',
};

export function isSandboxUrl(baseUrl: string): boolean {
  return new URL(baseUrl).hostname === 'sandbox.dojah.io';
}

/**
 * One ID number may be approved on only one account. The published sandbox
 * numbers are exempt, and only while we talk to the sandbox.
 */
export function duplicateCheckApplies(
  idType: IdType,
  idNumber: string,
  dojahBaseUrl: string,
): boolean {
  return !(isSandboxUrl(dojahBaseUrl) && SANDBOX_TEST_IDS[idType] === idNumber);
}

// ------------------------------------------------------------ provider results

export interface LivenessResult {
  livenessCheck: boolean;
  probability: number | null;
  faceDetected: boolean;
  multipleFaces: boolean;
}

export interface FaceMatchResult {
  match: boolean;
  confidence: number | null;
}

export interface Thresholds {
  livenessMinProbability: number;
  faceMatchMinConfidence: number;
}

export type LivenessFailure =
  'no_face' | 'multiple_faces' | 'not_live' | 'face_mismatch';

/**
 * Our own pass rule. The provider's booleans are necessary but not
 * sufficient: the scores must also clear PaySplit's thresholds.
 */
export function evaluateLiveness(
  liveness: LivenessResult,
  t: Thresholds,
): LivenessFailure | null {
  if (!liveness.faceDetected) return 'no_face';
  if (liveness.multipleFaces) return 'multiple_faces';
  if (
    !liveness.livenessCheck ||
    (liveness.probability ?? 0) < t.livenessMinProbability
  )
    return 'not_live';
  return null;
}

export function evaluateFaceMatch(
  face: FaceMatchResult,
  t: Thresholds,
): LivenessFailure | null {
  if (!face.match || (face.confidence ?? 0) < t.faceMatchMinConfidence)
    return 'face_mismatch';
  return null;
}

/** After a failed liveness attempt: try again, or rejected once attempts run out. */
export function statusAfterLivenessFailure(
  attemptsUsed: number,
  maxAttempts: number,
): KycStatus {
  return attemptsUsed >= maxAttempts ? 'REJECTED' : 'ACTION_REQUIRED';
}

// ------------------------------------------------------------ tiers and next step

export interface KycSnapshot {
  status: KycStatus;
  identityStatus: KycStepStatus;
  livenessStatus: KycStepStatus;
}

/** TIER_0 email verified · TIER_1 ID number verified · TIER_2 full KYC approved. */
export function computeTier(kyc: KycSnapshot | null): Tier {
  if (!kyc) return 'TIER_0';
  if (kyc.status === 'APPROVED') return 'TIER_2';
  if (kyc.identityStatus === 'PASSED') return 'TIER_1';
  return 'TIER_0';
}

export const TIER_ORDER: Record<Tier, number> = {
  TIER_0: 0,
  TIER_1: 1,
  TIER_2: 2,
};

export type KycNextStep =
  | 'complete_profile'
  | 'country_not_supported'
  | 'submit_identity'
  | 'submit_liveness'
  | 'contact_support'
  | 'none';

export function nextStep(
  profile: { country: string | null; phone: string | null },
  kyc: KycSnapshot | null,
): KycNextStep {
  if (kyc?.status === 'APPROVED') return 'none';
  if (kyc?.status === 'REJECTED') return 'contact_support';
  if (!profile.country || !profile.phone) return 'complete_profile';
  if (profile.country !== 'NG') return 'country_not_supported';
  if (!kyc || kyc.identityStatus !== 'PASSED') return 'submit_identity';
  return 'submit_liveness';
}
