import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AppConfigService } from '../config/app-config.service.js';
import type { CodePurpose, UserRole } from '../generated/prisma/enums.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  NotificationsService,
  NotificationType,
} from '../notifications/notifications.service.js';
import {
  accountExistsEmail,
  passwordChangedEmail,
  passwordResetCodeEmail,
  verificationCodeEmail,
} from '../notifications/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  checkCode,
  CODE_MAX_ATTEMPTS,
  CODE_RESEND_COOLDOWN_MS,
  CODE_TTL_MS,
  generateCode,
  hashCode,
} from './codes.js';
import { dummyPasswordHash, hashPassword, verifyPassword } from './password.js';
import { SessionTokens, TokensService } from './tokens.service.js';

export interface SignupInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

/** The same body is returned whether or not the email already has an account. */
export const SIGNUP_ACCEPTED_MESSAGE =
  'If this email can be used, we have sent a 6-digit verification code to it. Enter the code to verify your email.';
export const CODE_SENT_MESSAGE =
  'If an account needs it, a new 6-digit code has been sent. Codes expire after 15 minutes.';
export const RESET_REQUESTED_MESSAGE =
  'If an account exists for this email, we have sent a 6-digit reset code to it. Codes expire after 15 minutes.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  /** Key for code HMACs, derived so it differs from the JWT signing key. */
  private get codePepper(): string {
    return createHash('sha256')
      .update(
        `paysplit:verification-codes:${this.config.get('JWT_ACCESS_SECRET')}`,
      )
      .digest('hex');
  }

  // ---------------------------------------------------------------- signup

  async signup(input: SignupInput, meta: RequestMeta): Promise<void> {
    const email = normaliseEmail(input.email);
    const existing = await this.prisma.user.findUnique({ where: { email } });

    if (existing) {
      // No enumeration: the caller gets the same answer. The real owner
      // gets a code (still unverified) or a heads-up email (already verified).
      if (!existing.emailVerifiedAt) {
        await this.issueCode(existing, 'VERIFY_EMAIL', {
          respectCooldown: true,
        });
      } else {
        await this.notifications.send({
          userId: existing.id,
          to: existing.email,
          type: NotificationType.ACCOUNT_EXISTS,
          dedupeKey: `account_exists:${existing.id}:${hourBucket()}`,
          email: accountExistsEmail(existing.firstName),
        });
      }
      return;
    }

    const passwordHash = await hashPassword(input.password);
    let user;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            firstName: input.firstName.trim(),
            lastName: input.lastName.trim(),
            email,
            passwordHash,
          },
        });
        await this.audit.record(
          {
            action: AuditAction.SIGNUP,
            actorId: created.id,
            actorRole: 'USER',
            targetType: 'User',
            targetId: created.id,
            meta,
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      // Two simultaneous signups for one email: the loser gets the same answer.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )
        return;
      throw err;
    }
    await this.issueCode(user, 'VERIFY_EMAIL', { respectCooldown: false });
  }

  async resendVerification(rawEmail: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(rawEmail) },
    });
    if (!user || user.emailVerifiedAt) return;
    await this.issueCode(user, 'VERIFY_EMAIL', { respectCooldown: true });
  }

  async verifyEmail(
    rawEmail: string,
    code: string,
    meta: RequestMeta,
  ): Promise<SessionTokens> {
    const user = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(rawEmail) },
    });
    if (!user || user.emailVerifiedAt || user.role !== 'USER')
      throw invalidCode();

    await this.consumeCode(user.id, 'VERIFY_EMAIL', code);
    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: new Date(), lastLoginAt: new Date() },
      });
      await this.audit.record(
        {
          action: AuditAction.EMAIL_VERIFIED,
          actorId: user.id,
          actorRole: 'USER',
          targetType: 'User',
          targetId: user.id,
          meta,
        },
        tx,
      );
      return this.tokens.issueSession(user, meta, tx);
    });
  }

  // ---------------------------------------------------------------- sign-in

  /** Customer and admin sign-in share the logic; each only accepts its own role. */
  async signin(
    rawEmail: string,
    password: string,
    role: UserRole,
    meta: RequestMeta,
  ): Promise<SessionTokens> {
    const email = normaliseEmail(rawEmail);
    const user = await this.prisma.user.findUnique({ where: { email } });
    const passwordOk = user
      ? await verifyPassword(user.passwordHash, password)
      : await verifyPassword(await dummyPasswordHash(), password);

    const failure =
      role === 'ADMIN'
        ? AuditAction.ADMIN_LOGIN_FAILURE
        : AuditAction.LOGIN_FAILURE;
    if (!user || !passwordOk || user.role !== role) {
      await this.audit.recordSafely({
        action: failure,
        actorId: user?.id ?? null,
        actorRole: user ? user.role : 'ANONYMOUS',
        targetType: 'User',
        targetId: user?.id,
        meta,
        metadata: {
          reason: !user
            ? 'unknown_email'
            : !passwordOk
              ? 'bad_password'
              : 'wrong_portal',
        },
      });
      throw new AppException(
        ErrorCode.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (!user.emailVerifiedAt) {
      // Only reachable with the right password, so it reveals nothing new.
      throw new AppException(
        ErrorCode.EMAIL_NOT_VERIFIED,
        'Verify your email before signing in. We can send you a new code.',
        HttpStatus.FORBIDDEN,
        { nextStep: 'verify_email' },
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
      await this.audit.record(
        {
          action:
            role === 'ADMIN'
              ? AuditAction.ADMIN_LOGIN_SUCCESS
              : AuditAction.LOGIN_SUCCESS,
          actorId: user.id,
          actorRole: user.role,
          targetType: 'User',
          targetId: user.id,
          meta,
        },
        tx,
      );
      return this.tokens.issueSession(user, meta, tx);
    });
  }

  async logout(refreshToken: string, meta: RequestMeta): Promise<void> {
    const owner = await this.tokens.revokeFamilyOf(refreshToken);
    if (owner) {
      await this.audit.recordSafely({
        action: AuditAction.LOGOUT,
        actorId: owner.userId,
        actorRole: owner.role,
        targetType: 'User',
        targetId: owner.userId,
        meta,
      });
    }
  }

  // ---------------------------------------------------------------- password reset

  async forgotPassword(rawEmail: string, meta: RequestMeta): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(rawEmail) },
    });
    if (!user) return;
    const issued = await this.issueCode(user, 'RESET_PASSWORD', {
      respectCooldown: true,
    });
    if (issued) {
      await this.audit.recordSafely({
        action: AuditAction.PASSWORD_RESET_REQUESTED,
        actorId: user.id,
        actorRole: user.role,
        targetType: 'User',
        targetId: user.id,
        meta,
      });
    }
  }

  async resetPassword(
    rawEmail: string,
    code: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(rawEmail) },
    });
    if (!user) throw invalidCode();
    await this.consumeCode(user.id, 'RESET_PASSWORD', code);

    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          // The code reached this inbox, which proves ownership of the address.
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
        },
      });
      await this.tokens.revokeAllForUser(user.id, 'password_reset', tx);
      await this.audit.record(
        {
          action: AuditAction.PASSWORD_RESET,
          actorId: user.id,
          actorRole: user.role,
          targetType: 'User',
          targetId: user.id,
          meta,
        },
        tx,
      );
    });

    await this.notifications.send({
      userId: user.id,
      to: user.email,
      type: NotificationType.PASSWORD_CHANGED,
      dedupeKey: `password_changed:${user.id}:${Date.now()}`,
      email: passwordChangedEmail(user.firstName),
    });
  }

  /**
   * Changes the password of a signed-in user (customer or admin). Every
   * session ends, including the current one, because access tokens issued
   * before the change stop working; the response is a fresh session for
   * this device so the user stays signed in here.
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<SessionTokens> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (!(await verifyPassword(user.passwordHash, currentPassword))) {
      await this.audit.recordSafely({
        action: AuditAction.PASSWORD_CHANGED,
        actorId: user.id,
        actorRole: user.role,
        targetType: 'User',
        targetId: user.id,
        meta,
        metadata: { outcome: 'wrong_current_password' },
      });
      throw new AppException(
        ErrorCode.CURRENT_PASSWORD_INCORRECT,
        'Your current password is incorrect.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (currentPassword === newPassword) {
      throw AppException.validation({
        newPassword: ['newPassword must be different from currentPassword'],
      });
    }

    const passwordHash = await hashPassword(newPassword);
    const tokens = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, passwordChangedAt: new Date() },
      });
      const ended = await this.tokens.revokeAllForUser(
        user.id,
        'password_changed',
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.PASSWORD_CHANGED,
          actorId: user.id,
          actorRole: user.role,
          targetType: 'User',
          targetId: user.id,
          meta,
          metadata: { outcome: 'changed', sessionsEnded: ended },
        },
        tx,
      );
      return this.tokens.issueSession(user, meta, tx);
    });

    await this.notifications.send({
      userId: user.id,
      to: user.email,
      type: NotificationType.PASSWORD_CHANGED,
      dedupeKey: `password_changed:${user.id}:${Date.now()}`,
      email: passwordChangedEmail(user.firstName),
    });
    return tokens;
  }

  // ---------------------------------------------------------------- codes

  /**
   * Creates a fresh code (retiring older unused ones) and emails it.
   * Returns false when the cooldown stopped it.
   */
  private async issueCode(
    user: { id: string; email: string; firstName: string },
    purpose: CodePurpose,
    opts: { respectCooldown: boolean },
  ): Promise<boolean> {
    if (opts.respectCooldown) {
      const latest = await this.prisma.verificationCode.findFirst({
        where: { userId: user.id, purpose },
        orderBy: { createdAt: 'desc' },
      });
      if (
        latest &&
        Date.now() - latest.createdAt.getTime() < CODE_RESEND_COOLDOWN_MS
      ) {
        // Silent: answering differently would reveal that the account exists.
        return false;
      }
    }

    const code = generateCode();
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.verificationCode.updateMany({
        where: { userId: user.id, purpose, usedAt: null },
        data: { usedAt: new Date() },
      });
      return tx.verificationCode.create({
        data: {
          userId: user.id,
          purpose,
          codeHash: hashCode(this.codePepper, user.id, code),
          expiresAt: new Date(Date.now() + CODE_TTL_MS),
        },
      });
    });

    const isVerify = purpose === 'VERIFY_EMAIL';
    await this.notifications.send({
      userId: user.id,
      to: user.email,
      type: isVerify
        ? NotificationType.VERIFY_EMAIL
        : NotificationType.PASSWORD_RESET_CODE,
      dedupeKey: `${isVerify ? 'verify_email' : 'reset_password'}:${row.id}`,
      email: isVerify
        ? verificationCodeEmail(user.firstName, code)
        : passwordResetCodeEmail(user.firstName, code),
    });
    return true;
  }

  /**
   * Checks the latest code for this purpose under a row lock, so parallel
   * guesses cannot each get their own "attempt". Wrong guesses are counted;
   * the fifth locks the code. Throws `invalid_code` on any failure.
   */
  private async consumeCode(
    userId: string,
    purpose: CodePurpose,
    submitted: string,
  ): Promise<void> {
    const submittedHash = hashCode(this.codePepper, userId, submitted);
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "VerificationCode"
        WHERE "userId" = ${userId}::uuid AND purpose = ${purpose}::"CodePurpose"
        ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`;
      if (!rows.length) return { ok: false as const, remaining: 0 };
      const stored = await tx.verificationCode.findUniqueOrThrow({
        where: { id: rows[0].id },
      });
      const check = checkCode(stored, submittedHash, new Date());
      if (check.ok) {
        await tx.verificationCode.update({
          where: { id: stored.id },
          data: { usedAt: new Date() },
        });
        return { ok: true as const };
      }
      if (check.reason === 'mismatch') {
        const updated = await tx.verificationCode.update({
          where: { id: stored.id },
          data: { attempts: { increment: 1 } },
        });
        return {
          ok: false as const,
          remaining: Math.max(0, CODE_MAX_ATTEMPTS - updated.attempts),
        };
      }
      return { ok: false as const, remaining: 0 };
    });
    if (!result.ok) throw invalidCode(result.remaining);
  }
}

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hourBucket(): string {
  return new Date().toISOString().slice(0, 13);
}

function invalidCode(remainingAttempts = 0): AppException {
  return new AppException(
    ErrorCode.INVALID_CODE,
    remainingAttempts > 0
      ? 'That code is not valid. Check it and try again.'
      : 'That code is invalid or has expired. Request a new code.',
    HttpStatus.BAD_REQUEST,
    { remainingAttempts },
  );
}
