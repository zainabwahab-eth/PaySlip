import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { FieldEncryptionService } from '../common/crypto/field-encryption.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { maskTail } from '../common/masking.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AppConfigService } from '../config/app-config.service.js';
import type { KycVerification, User } from '../generated/prisma/client.js';
import type { IdType } from '../generated/prisma/enums.js';
import {
  NotificationsService,
  NotificationType,
} from '../notifications/notifications.service.js';
import {
  kycApprovedEmail,
  kycRejectedEmail,
} from '../notifications/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DojahClient } from '../providers/dojah/dojah.client.js';
import { ProviderUnavailableError } from '../providers/provider.error.js';
import { SalaryAccountService } from '../salary-account/salary-account.service.js';
import {
  computeTier,
  duplicateCheckApplies,
  evaluateFaceMatch,
  evaluateLiveness,
  type KycNextStep,
  type LivenessFailure,
  nextStep,
  statusAfterLivenessFailure,
} from './kyc-rules.js';
import type { KycStatusDto } from './kyc.dto.js';
import { checkSelfie } from './selfie.js';

const STEP_MESSAGES: Record<KycNextStep, string> = {
  complete_profile: 'Add your country and phone number to start verification.',
  country_not_supported:
    'Identity verification is only available for Nigeria at the moment.',
  submit_identity: 'Verify your NIN or BVN.',
  submit_liveness: 'Take a selfie to finish verification.',
  contact_support:
    'Verification could not be completed. Please contact PaySplit support.',
  none: 'Your identity is verified.',
};

const LIVENESS_MESSAGES: Record<LivenessFailure, string> = {
  no_face:
    'We could not find a face in the photo. Face the camera in good light and try again.',
  multiple_faces:
    'More than one face is in the photo. Make sure only you are in the frame.',
  not_live:
    'We could not confirm the photo was taken live. Take a new selfie and try again.',
  face_mismatch:
    'The selfie does not match the photo on your ID. Try again in good light, facing the camera.',
};

@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dojah: DojahClient,
    private readonly crypto: FieldEncryptionService,
    private readonly salaryAccounts: SalaryAccountService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ---------------------------------------------------------------- status

  async status(userId: string): Promise<KycStatusDto> {
    const [user, kyc, account] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      this.prisma.kycVerification.findUnique({ where: { userId } }),
      this.salaryAccounts.getForUser(userId),
    ]);
    const step = nextStep(user, kyc);
    const max = this.config.get('KYC_MAX_LIVENESS_ATTEMPTS');
    return {
      status: kyc?.status ?? 'NOT_STARTED',
      tier: user.tier,
      steps: {
        profile: user.country && user.phone ? 'PASSED' : 'PENDING',
        identity: kyc?.identityStatus ?? 'PENDING',
        liveness: kyc?.livenessStatus ?? 'PENDING',
      },
      idType: kyc?.idType ?? null,
      idNumberMasked: kyc?.idNumberMasked ?? null,
      livenessAttemptsRemaining: Math.max(
        0,
        max - (kyc?.livenessAttempts ?? 0),
      ),
      failureReason:
        kyc?.status === 'APPROVED' ? null : (kyc?.failureReason ?? null),
      nextStep: step,
      message: STEP_MESSAGES[step],
      approvedAt: kyc?.approvedAt?.toISOString() ?? null,
      salaryAccount: account ? this.salaryAccounts.toDto(account) : null,
    };
  }

  // ---------------------------------------------------------------- identity

  async submitIdentity(
    userId: string,
    idType: IdType,
    idNumber: string,
    meta: RequestMeta,
  ): Promise<KycStatusDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const existing = await this.prisma.kycVerification.findUnique({
      where: { userId },
    });
    this.assertCanStart(user, existing);
    if (existing?.identityStatus === 'PASSED') {
      throw stepNotAvailable(
        'Your ID is already verified. Continue with the selfie step.',
        'submit_liveness',
      );
    }

    const idNumberHash = this.crypto.blindIndex(idType, idNumber);
    await this.assertNotInUse(userId, idType, idNumber, idNumberHash);

    let found: boolean;
    try {
      found = (await this.dojah.lookupIdentity(idType, idNumber)).found;
    } catch (err) {
      throw providerUnavailable(err);
    }

    const record = {
      idType,
      idNumberEncrypted: this.crypto.encrypt(idNumber),
      idNumberMasked: maskTail(idNumber),
      idNumberHash,
      identityStatus: found ? ('PASSED' as const) : ('FAILED' as const),
      identityVerifiedAt: found ? new Date() : null,
      status: found ? ('IN_PROGRESS' as const) : ('ACTION_REQUIRED' as const),
      failureReason: found ? null : 'identity_not_found',
    };
    await this.prisma.$transaction(async (tx) => {
      const kyc = await tx.kycVerification.upsert({
        where: { userId },
        create: { userId, ...record },
        update: record,
      });
      await tx.user.update({
        where: { id: userId },
        data: { kycStatus: kyc.status, tier: computeTier(kyc) },
      });
      await this.audit.record(
        {
          action: AuditAction.KYC_IDENTITY_SUBMITTED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'KycVerification',
          targetId: kyc.id,
          meta,
          metadata: { idType, result: found ? 'passed' : 'not_found' },
        },
        tx,
      );
    });

    if (!found) {
      throw new AppException(
        ErrorCode.IDENTITY_NOT_FOUND,
        `We could not find that ${idType}. Check the number and try again.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { nextStep: 'submit_identity' },
      );
    }
    return this.status(userId);
  }

  // ---------------------------------------------------------------- liveness

  async submitLiveness(
    userId: string,
    selfieImage: string,
    meta: RequestMeta,
  ): Promise<KycStatusDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const kyc = await this.prisma.kycVerification.findUnique({
      where: { userId },
    });
    this.assertCanStart(user, kyc);
    if (!kyc || kyc.identityStatus !== 'PASSED') {
      throw stepNotAvailable(
        'Verify your NIN or BVN first.',
        'submit_identity',
      );
    }

    const selfie = checkSelfie(selfieImage);
    if (!selfie.ok) {
      throw new AppException(
        ErrorCode.INVALID_IMAGE,
        'Send a JPEG or PNG selfie between 2 KB and 5 MB, base64-encoded.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { reason: selfie.reason },
      );
    }

    const thresholds = {
      livenessMinProbability: this.config.get('KYC_LIVENESS_MIN_PROBABILITY'),
      faceMatchMinConfidence: this.config.get('KYC_FACE_MATCH_MIN_CONFIDENCE'),
    };
    const idNumber = this.crypto.decrypt(kyc.idNumberEncrypted);

    let failure: LivenessFailure | 'identity_not_found' | null;
    let probability: number | null;
    let confidence: number | null = null;
    try {
      const liveness = await this.dojah.checkLiveness(selfie.base64);
      probability = liveness.probability;
      failure = evaluateLiveness(liveness, thresholds);
      if (!failure) {
        const face = await this.dojah.verifySelfie(
          kyc.idType,
          idNumber,
          selfie.base64,
        );
        if (!face.found) {
          failure = 'identity_not_found';
        } else {
          confidence = face.confidence;
          failure = evaluateFaceMatch(face, thresholds);
        }
      }
    } catch (err) {
      // A provider outage does not use up an attempt.
      throw providerUnavailable(err);
    }

    if (failure)
      return this.recordLivenessFailure(
        user,
        kyc,
        failure,
        probability,
        confidence,
        meta,
      );
    await this.approve(user, kyc, idNumber, probability, confidence, meta);

    const account = await this.salaryAccounts
      .provision(userId)
      .catch((err: unknown) => {
        this.logger.error(
          { err: (err as Error).message },
          'Salary account provisioning crashed',
        );
        return null;
      });
    await this.notifications.send({
      userId,
      to: user.email,
      type: NotificationType.KYC_APPROVED,
      dedupeKey: `kyc_approved:${kyc.id}`,
      email: kycApprovedEmail(user.firstName, account?.status === 'ACTIVE'),
    });
    return this.status(userId);
  }

  private async recordLivenessFailure(
    user: User,
    kyc: KycVerification,
    failure: LivenessFailure | 'identity_not_found',
    probability: number | null,
    confidence: number | null,
    meta: RequestMeta,
  ): Promise<never> {
    const max = this.config.get('KYC_MAX_LIVENESS_ATTEMPTS');
    const updated = await this.prisma.$transaction(async (tx) => {
      const identityLost = failure === 'identity_not_found';
      const row = await tx.kycVerification.update({
        where: { id: kyc.id },
        data: identityLost
          ? {
              identityStatus: 'FAILED',
              identityVerifiedAt: null,
              status: 'ACTION_REQUIRED',
              failureReason: failure,
            }
          : {
              livenessAttempts: { increment: 1 },
              livenessStatus: 'FAILED',
              livenessProbability: probability,
              faceMatchConfidence: confidence,
              failureReason: failure,
            },
      });
      const status = identityLost
        ? row.status
        : statusAfterLivenessFailure(row.livenessAttempts, max);
      const final = await tx.kycVerification.update({
        where: { id: kyc.id },
        data: { status },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { kycStatus: status, tier: computeTier(final) },
      });
      await this.audit.record(
        {
          action:
            status === 'REJECTED'
              ? AuditAction.KYC_REJECTED
              : AuditAction.KYC_LIVENESS_SUBMITTED,
          actorId: user.id,
          actorRole: 'USER',
          targetType: 'KycVerification',
          targetId: kyc.id,
          meta,
          metadata: {
            result: 'failed',
            reason: failure,
            attempt: row.livenessAttempts,
            probability,
            confidence,
          },
        },
        tx,
      );
      return final;
    });

    if (updated.status === 'REJECTED') {
      await this.notifications.send({
        userId: user.id,
        to: user.email,
        type: NotificationType.KYC_REJECTED,
        dedupeKey: `kyc_rejected:${kyc.id}`,
        email: kycRejectedEmail(user.firstName),
      });
    }

    const remaining = Math.max(0, max - updated.livenessAttempts);
    if (failure === 'identity_not_found') {
      throw new AppException(
        ErrorCode.IDENTITY_NOT_FOUND,
        'We could no longer find your ID record. Submit your NIN or BVN again.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { nextStep: 'submit_identity' },
      );
    }
    throw new AppException(
      ErrorCode.LIVENESS_FAILED,
      updated.status === 'REJECTED'
        ? 'Verification could not be completed after several attempts. Please contact PaySplit support.'
        : LIVENESS_MESSAGES[failure],
      HttpStatus.UNPROCESSABLE_ENTITY,
      {
        reason: failure,
        attemptsRemaining: remaining,
        status: updated.status,
        nextStep:
          updated.status === 'REJECTED' ? 'contact_support' : 'submit_liveness',
      },
    );
  }

  /**
   * Both stages passed. The duplicate-identity check is repeated under an
   * advisory lock on the ID hash so two accounts cannot be approved with the
   * same number at the same moment.
   */
  private async approve(
    user: User,
    kyc: KycVerification,
    idNumber: string,
    probability: number | null,
    confidence: number | null,
    meta: RequestMeta,
  ): Promise<void> {
    const inUse = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${kyc.idNumberHash}, 0))) AS lock`;
      const rows = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM "KycVerification" WHERE id = ${kyc.id}::uuid FOR UPDATE`;
      if (rows[0]?.status === 'APPROVED') return false;

      if (
        duplicateCheckApplies(
          kyc.idType,
          idNumber,
          this.config.get('DOJAH_BASE_URL'),
        ) &&
        (await tx.kycVerification.count({
          where: {
            idNumberHash: kyc.idNumberHash,
            status: 'APPROVED',
            userId: { not: user.id },
          },
        })) > 0
      ) {
        await tx.kycVerification.update({
          where: { id: kyc.id },
          data: {
            identityStatus: 'FAILED',
            status: 'ACTION_REQUIRED',
            failureReason: 'identity_in_use',
          },
        });
        await tx.user.update({
          where: { id: user.id },
          data: { kycStatus: 'ACTION_REQUIRED', tier: 'TIER_0' },
        });
        return true;
      }

      const now = new Date();
      await tx.kycVerification.update({
        where: { id: kyc.id },
        data: {
          status: 'APPROVED',
          livenessStatus: 'PASSED',
          livenessAttempts: { increment: 1 },
          livenessProbability: probability,
          faceMatchConfidence: confidence,
          livenessVerifiedAt: now,
          approvedAt: now,
          failureReason: null,
        },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { kycStatus: 'APPROVED', tier: 'TIER_2' },
      });
      await this.salaryAccounts.createPending(user.id, tx);
      await this.audit.record(
        {
          action: AuditAction.KYC_APPROVED,
          actorId: user.id,
          actorRole: 'USER',
          targetType: 'KycVerification',
          targetId: kyc.id,
          meta,
          metadata: { idType: kyc.idType, probability, confidence },
        },
        tx,
      );
      return false;
    });
    if (inUse) throw identityInUse();
  }

  // ---------------------------------------------------------------- guards

  private assertCanStart(user: User, kyc: KycVerification | null): void {
    if (kyc?.status === 'APPROVED') {
      throw new AppException(
        ErrorCode.KYC_ALREADY_APPROVED,
        'Your identity is already verified.',
        HttpStatus.CONFLICT,
        {
          nextStep: 'none',
        },
      );
    }
    if (kyc?.status === 'REJECTED') {
      throw new AppException(
        ErrorCode.KYC_REJECTED,
        'Verification could not be completed. Please contact PaySplit support.',
        HttpStatus.FORBIDDEN,
        { nextStep: 'contact_support' },
      );
    }
    if (!user.country || !user.phone) {
      throw new AppException(
        ErrorCode.PROFILE_INCOMPLETE,
        'Add your country and phone number first (PATCH /api/v1/me/profile).',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { nextStep: 'complete_profile' },
      );
    }
    if (user.country !== 'NG') {
      throw new AppException(
        ErrorCode.COUNTRY_NOT_SUPPORTED,
        'Identity verification is only available for Nigeria at the moment.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { country: user.country, supportedCountries: ['NG'] },
      );
    }
  }

  private async assertNotInUse(
    userId: string,
    idType: IdType,
    idNumber: string,
    hash: string,
  ): Promise<void> {
    if (
      !duplicateCheckApplies(
        idType,
        idNumber,
        this.config.get('DOJAH_BASE_URL'),
      )
    )
      return;
    const taken = await this.prisma.kycVerification.count({
      where: {
        idNumberHash: hash,
        status: 'APPROVED',
        userId: { not: userId },
      },
    });
    if (taken > 0) throw identityInUse();
  }
}

function stepNotAvailable(message: string, next: KycNextStep): AppException {
  return new AppException(
    ErrorCode.KYC_STEP_NOT_AVAILABLE,
    message,
    HttpStatus.CONFLICT,
    { nextStep: next },
  );
}

function identityInUse(): AppException {
  return new AppException(
    ErrorCode.IDENTITY_IN_USE,
    'This ID number is already verified on another PaySplit account. Contact support if this is your number.',
    HttpStatus.CONFLICT,
    { nextStep: 'contact_support' },
  );
}

function providerUnavailable(err: unknown): AppException {
  if (!(err instanceof ProviderUnavailableError)) throw err;
  return new AppException(
    ErrorCode.PROVIDER_UNAVAILABLE,
    'Our verification partner is not responding. Your progress is saved; please try again shortly.',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}
