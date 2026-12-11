import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { ActorRole } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { RequestMeta } from '../common/request-meta.js';

/** Audit action names. Keep them stable: they are queried later. */
export const AuditAction = {
  SIGNUP: 'auth.signup',
  EMAIL_VERIFIED: 'auth.email_verified',
  LOGIN_SUCCESS: 'auth.login_success',
  LOGIN_FAILURE: 'auth.login_failure',
  ADMIN_LOGIN_SUCCESS: 'admin.login_success',
  ADMIN_LOGIN_FAILURE: 'admin.login_failure',
  LOGOUT: 'auth.logout',
  REFRESH_TOKEN_REUSE: 'auth.refresh_token_reuse_detected',
  PASSWORD_RESET_REQUESTED: 'auth.password_reset_requested',
  PASSWORD_RESET: 'auth.password_reset',
  PASSWORD_CHANGED: 'auth.password_changed',
  SESSION_REVOKED: 'auth.session_revoked',
  LOGOUT_ALL: 'auth.logout_all',
  ADMIN_SEEDED: 'admin.seeded',
  PROFILE_UPDATED: 'user.profile_updated',
  KYC_IDENTITY_SUBMITTED: 'kyc.identity_submitted',
  KYC_LIVENESS_SUBMITTED: 'kyc.liveness_submitted',
  KYC_APPROVED: 'kyc.approved',
  KYC_REJECTED: 'kyc.rejected',
  SALARY_ACCOUNT_PROVISIONED: 'salary_account.provisioned',
  SALARY_ACCOUNT_FAILED: 'salary_account.failed',
  SPLIT_RULE_ACTIVATED: 'split_rule.activated',
  SPLIT_RULE_PAUSED: 'split_rule.paused',
  SPLIT_RULE_RESUMED: 'split_rule.resumed',
  SPLIT_RULE_DELETED: 'split_rule.deleted',
  WALLET_ARCHIVED: 'wallet.archived',
  WALLET_MOVED_TO_SALARY: 'wallet.moved_to_salary',
  BENEFICIARY_CREATED: 'beneficiary.created',
  BENEFICIARY_UPDATED: 'beneficiary.updated',
  BENEFICIARY_DELETED: 'beneficiary.deleted',
  SPLIT_EXECUTED: 'split.executed',
  SPLIT_RUN_NOW: 'split.run_now',
  TRANSFER_CREATED: 'transfer.created',
  TRANSFER_FAILED: 'transfer.failed',
  TRANSFER_REVERSED: 'transfer.reversed',
  ADMIN_USER_VIEWED: 'admin.user_viewed',
  ADMIN_PAYIN_CREATED: 'admin.payin_created',
  ADMIN_PAYIN_FAILED: 'admin.payin_failed',
  ADMIN_PROFILE_UPDATED: 'admin.profile_updated',
} as const;
export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

export interface AuditEntry {
  action: AuditAction;
  actorId?: string | null;
  actorRole: ActorRole;
  targetType?: string;
  targetId?: string;
  meta?: RequestMeta;
  /** Never put secrets, codes, full identity or account numbers here. */
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records an entry. Pass `tx` to write inside the caller's transaction so
   * the audit row commits or rolls back with the action it describes.
   */
  async record(
    entry: AuditEntry,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    await db.auditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actorId ?? null,
        actorRole: entry.actorRole,
        targetType: entry.targetType,
        targetId: entry.targetId,
        ip: entry.meta?.ip,
        userAgent: entry.meta?.userAgent?.slice(0, 300),
        metadata: (entry.metadata ?? undefined) as
          Prisma.InputJsonValue | undefined,
      },
    });
  }

  /** For events outside a transaction where losing the audit row must not fail the request. */
  async recordSafely(entry: AuditEntry): Promise<void> {
    try {
      await this.record(entry);
    } catch (err) {
      this.logger.error(
        `audit write failed for ${entry.action}: ${(err as Error).message}`,
      );
    }
  }
}
