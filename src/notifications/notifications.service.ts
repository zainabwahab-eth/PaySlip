import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { maskEmail } from '../common/masking.js';
import { AppConfigService } from '../config/app-config.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailSendError, ResendClient } from './resend.client.js';
import type { RenderedEmail } from './templates.js';

export const NotificationType = {
  VERIFY_EMAIL: 'VERIFY_EMAIL',
  PASSWORD_RESET_CODE: 'PASSWORD_RESET_CODE',
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  KYC_APPROVED: 'KYC_APPROVED',
  KYC_REJECTED: 'KYC_REJECTED',
  SALARY_RECEIVED: 'SALARY_RECEIVED',
  SPLIT_SUMMARY: 'SPLIT_SUMMARY',
  TRANSFER_FAILED: 'TRANSFER_FAILED',
  TRANSFER_REVERSED: 'TRANSFER_REVERSED',
  TRANSFER_RECEIPT: 'TRANSFER_RECEIPT',
} as const;
export type NotificationType =
  (typeof NotificationType)[keyof typeof NotificationType];

/** Preference field each optional email is controlled by. Types not listed here are mandatory. */
export const OPTIONAL_EMAILS = {
  SALARY_RECEIVED: 'salaryReceived',
  SPLIT_SUMMARY: 'splitSummary',
  TRANSFER_RECEIPT: 'transferReceipt',
  TRANSFER_FAILED: 'transferFailed',
  TRANSFER_REVERSED: 'transferFailed',
} as const satisfies Partial<Record<NotificationType, string>>;
export type PreferenceField =
  (typeof OPTIONAL_EMAILS)[keyof typeof OPTIONAL_EMAILS];

export interface SendRequest {
  userId: string | null;
  to: string;
  type: NotificationType;
  /** Unique per event, e.g. `verify_email:<codeId>`. The same key never sends twice. */
  dedupeKey: string;
  email: RenderedEmail;
  /** What the in-app feed item opens: a transaction (by reference) or a split. */
  target?: { type: 'TRANSACTION' | 'SPLIT_EXECUTION'; id: string };
}

export type SendOutcome =
  'sent' | 'duplicate' | 'failed' | 'opted_out' | 'skipped';

/**
 * Sends transactional email through Resend and records each one. A failed
 * send is stored as FAILED (never thrown at the caller), so an email outage
 * cannot break sign-up or password reset; the job runner (Task 3) retries.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly resend: ResendClient,
    private readonly config: AppConfigService,
  ) {}

  async send(req: SendRequest): Promise<SendOutcome> {
    await this.addToFeed(req);
    if (req.userId && (await this.optedOut(req.userId, req.type))) {
      return 'opted_out';
    }
    let notificationId: string;
    try {
      const row = await this.prisma.notification.create({
        data: {
          userId: req.userId,
          type: req.type,
          dedupeKey: req.dedupeKey,
          recipientMasked: maskEmail(req.to),
        },
      });
      notificationId = row.id;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return 'duplicate';
      }
      throw err;
    }

    if (this.config.get('EMAIL_DELIVERY') === 'off') {
      await this.prisma.notification.update({
        where: { id: notificationId },
        data: { status: 'SKIPPED', error: 'email delivery is off' },
      });
      return 'skipped';
    }

    try {
      const { id } = await this.resend.send({
        to: req.to,
        subject: req.email.subject,
        html: req.email.html,
        text: req.email.text,
        idempotencyKey: req.dedupeKey,
      });
      await this.prisma.notification.update({
        where: { id: notificationId },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          providerMessageId: id,
          attempts: { increment: 1 },
        },
      });
      return 'sent';
    } catch (err) {
      const message =
        err instanceof EmailSendError ? err.message : 'unexpected error';
      this.logger.warn(
        `email ${req.type} to ${maskEmail(req.to)} failed: ${message}`,
      );
      await this.prisma.notification.update({
        where: { id: notificationId },
        data: {
          status: 'FAILED',
          error: message.slice(0, 500),
          attempts: { increment: 1 },
        },
      });
      return 'failed';
    }
  }

  /** True when `type` is optional and the user turned it off. */
  /**
   * The in-app feed gets the event even when its email is turned off. The
   * dedupe key makes a retried send add nothing. A feed failure is logged,
   * never thrown, like an email failure.
   */
  private async addToFeed(req: SendRequest): Promise<void> {
    const inApp = req.email.inApp;
    if (!req.userId || !inApp) return;
    try {
      await this.prisma.inboxNotification.createMany({
        data: {
          userId: req.userId,
          type: req.type,
          title: inApp.title,
          body: inApp.body,
          targetType: req.target?.type ?? null,
          targetId: req.target?.id ?? null,
          dedupeKey: req.dedupeKey,
        },
        skipDuplicates: true,
      });
    } catch (err) {
      this.logger.warn(
        { type: req.type, err: (err as Error).message },
        'Could not add the notification to the in-app feed',
      );
    }
  }

  private async optedOut(
    userId: string,
    type: NotificationType,
  ): Promise<boolean> {
    const field = (OPTIONAL_EMAILS as Partial<Record<string, PreferenceField>>)[
      type
    ];
    if (!field) return false;
    const pref = await this.prisma.notificationPreference.findUnique({
      where: { userId },
    });
    // The email switch turns every optional email off; security emails never reach here.
    return pref ? !pref.emailEnabled || !pref[field] : false;
  }
}
