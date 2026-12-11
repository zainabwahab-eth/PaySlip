import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { formatNaira } from '../common/money.js';
import { JobsService, JobType } from '../jobs/jobs.service.js';
import {
  NotificationsService,
  NotificationType,
} from '../notifications/notifications.service.js';
import { salaryReceivedEmail } from '../notifications/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SplitEngineService } from '../split-engine/split-engine.service.js';
import { TransfersService } from '../transfers/transfers.service.js';
import { SalaryIntakeService } from './salary-intake.service.js';

interface WalletCreditedSummary {
  transaction: {
    reference: string | null;
    status: string | null;
    amountPaid: number | null;
    fee: number | null;
    feePaidBy: string | null;
    paidAt: string | null;
    senderName: string | null;
  } | null;
  wallet: { reference: string | null } | null;
}

/** Registers the salary intake job handlers with the job runner. */
@Injectable()
export class SalaryIntakeJobs implements OnModuleInit {
  private readonly logger = new Logger(SalaryIntakeJobs.name);

  constructor(
    private readonly jobs: JobsService,
    private readonly intake: SalaryIntakeService,
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly engine: SplitEngineService,
    private readonly transfers: TransfersService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(JobType.POLL_SALARY_CREDITS, () => this.pollAll());
    this.jobs.register(JobType.PROCESS_SALARY_PAYMENT, (p) =>
      this.processPayment(String(p.salaryPaymentId)),
    );
    this.jobs.register(JobType.PROCESS_WEBHOOK_EVENT, (p) =>
      this.processWebhook(String(p.webhookEventId)),
    );
  }

  /** One statement call per ACTIVE salary account (the HePaid rate limit is shared, so stay frugal). */
  async pollAll(): Promise<void> {
    const accounts = await this.prisma.salaryAccount.findMany({
      where: { status: 'ACTIVE' },
    });
    let failures = 0;
    for (const account of accounts) {
      try {
        await this.intake.pollAccount(account);
      } catch (err) {
        failures++;
        this.logger.warn(
          { salaryAccountId: account.id, err: (err as Error).message },
          'Salary poll failed',
        );
      }
    }
    if (accounts.length && failures === accounts.length)
      throw new Error('Every salary poll failed');
  }

  /**
   * Follow-up for a newly recorded salary: the "salary received" email (once,
   * by dedupe key), then the automatic split. Both are idempotent, so a retry
   * after a crash repeats nothing: the split is unique per payment and per
   * pay cycle.
   */
  async processPayment(salaryPaymentId: string): Promise<void> {
    const payment = await this.prisma.salaryPayment.findUniqueOrThrow({
      where: { id: salaryPaymentId },
      include: { user: true, transaction: { select: { reference: true } } },
    });
    if (payment.status === 'PROCESSED') return;

    await this.notifications.send({
      userId: payment.userId,
      to: payment.user.email,
      type: NotificationType.SALARY_RECEIVED,
      dedupeKey: `salary_received:${payment.id}`,
      target: { type: 'TRANSACTION', id: payment.transaction.reference },
      email: salaryReceivedEmail(
        payment.user.firstName,
        formatNaira(payment.amount),
        payment.senderName,
        payment.receivedAt.toLocaleDateString('en-GB', {
          timeZone: 'Africa/Lagos',
          dateStyle: 'medium',
        }),
      ),
    });
    const result = await this.engine.runAuto(payment.id);
    await this.prisma.salaryPayment.update({
      where: { id: payment.id },
      data: {
        status: 'PROCESSED',
        processedAt: new Date(),
        // Kept so the salary (and an admin pay-in) can say why it wasn't split.
        ...(!result.ran &&
          result.reason !== 'already_split' && {
            splitSkipReason: result.reason,
          }),
      },
    });
  }

  async processWebhook(webhookEventId: string): Promise<void> {
    const event = await this.prisma.webhookEvent.findUniqueOrThrow({
      where: { id: webhookEventId },
    });
    if (event.processedAt) return;

    let note: string | null = null;
    if (event.type === 'wallet.credited') {
      note = await this.handleWalletCredited(
        event.summary as unknown as WalletCreditedSummary,
      );
    } else if (event.type.startsWith('transfer.')) {
      // The event only tells us to look: the outcome applied is the one
      // GET /transfers/{ref} returns, through the same reconciliation as the poller.
      const ref = (
        event.summary as { transfer?: { reference?: string | null } }
      )?.transfer?.reference;
      if (!ref) note = 'incomplete_event';
      else if (!(await this.transfers.reconcileByReference(ref)))
        note = 'unknown_transfer';
    } else {
      note = 'ignored_type';
    }
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), error: note },
    });
  }

  /** Same path as the poller. Returns a note when the event is skipped. */
  private async handleWalletCredited(
    s: WalletCreditedSummary,
  ): Promise<string | null> {
    const txn = s.transaction;
    const walletRef = s.wallet?.reference;
    if (!txn?.reference || !walletRef || txn.amountPaid == null)
      return 'incomplete_event';
    if (txn.status !== 'Succeeded') return 'not_succeeded';

    const account = await this.prisma.salaryAccount.findUnique({
      where: { providerReference: walletRef },
    });
    if (!account) return 'unknown_wallet';

    // The wallet received amountPaid minus the fee when the recipient paid it
    // (that is also the movement amount the poller sees).
    const fee = BigInt(txn.fee ?? 0);
    const paid = BigInt(txn.amountPaid);
    const net = txn.feePaidBy === 'Recipient' ? paid - fee : paid;
    if (net <= 0n) return 'non_positive_amount';

    await this.intake.recordCredit({
      salaryAccount: account,
      providerReference: txn.reference,
      amount: net,
      fee: txn.feePaidBy === 'Recipient' ? fee : 0n,
      receivedAt: txn.paidAt ? new Date(txn.paidAt) : new Date(),
      senderName: txn.senderName,
      source: 'WEBHOOK',
    });
    return null;
  }
}
