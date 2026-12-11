import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../auth/decorators.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { AppConfigService } from '../config/app-config.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { JobsService, JobType } from '../jobs/jobs.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { verifyHePaidSignature } from './webhook-signature.js';

interface HePaidEvent {
  id?: string;
  type?: string;
  mode?: string;
  data?: Record<string, unknown>;
}

/**
 * HePaid webhook receiver. Verifies the signature on the raw bytes, stores
 * the event once (by event id), answers 200 straight away, and leaves the
 * work to a job that runs the same handler as the poller. Disabled (404)
 * while HEPAID_WEBHOOK_SECRET is not set: the endpoint can't be registered
 * with the shared sandbox, so polling is the source of truth.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
  ) {}

  @Post('hepaid')
  @HttpCode(HttpStatus.OK)
  async hepaid(
    @Req() req: Request,
    @Headers('hepaid-signature') signature?: string,
  ): Promise<{ received: true; duplicate: boolean }> {
    const secret = this.config.get('HEPAID_WEBHOOK_SECRET');
    if (!secret) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Webhooks are not enabled.',
        HttpStatus.NOT_FOUND,
      );
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const check = verifyHePaidSignature(raw, signature, secret);
    if (!check.ok) {
      this.logger.warn({ reason: check.reason }, 'Rejected HePaid webhook');
      throw new AppException(
        ErrorCode.INVALID_SIGNATURE,
        'Invalid webhook signature.',
        HttpStatus.BAD_REQUEST,
      );
    }

    let event: HePaidEvent;
    try {
      event = JSON.parse(raw.toString('utf8')) as HePaidEvent;
    } catch {
      throw new AppException(
        ErrorCode.BAD_REQUEST,
        'Body is not valid JSON.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!event.id || !event.type) {
      throw new AppException(
        ErrorCode.BAD_REQUEST,
        'Event id and type are required.',
        HttpStatus.BAD_REQUEST,
      );
    }

    let rowId: string;
    try {
      rowId = await this.prisma.$transaction(async (tx) => {
        const row = await tx.webhookEvent.create({
          data: {
            provider: 'hepaid',
            eventId: event.id!,
            type: event.type!,
            signatureValid: true,
            summary: summarise(event) as Prisma.InputJsonObject,
          },
        });
        await this.jobs.enqueue(
          JobType.PROCESS_WEBHOOK_EVENT,
          { webhookEventId: row.id },
          { uniqueKey: `webhook:${row.id}` },
          tx,
        );
        return row.id;
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return { received: true, duplicate: true };
      }
      throw err;
    }

    // Answer first; the work runs right after (and the tick retries it if this fails).
    setImmediate(() => {
      this.jobs
        .runNow(`webhook:${rowId}`)
        .catch((err: unknown) =>
          this.logger.warn(
            { err: (err as Error).message },
            'Inline webhook job failed',
          ),
        );
    });
    return { received: true, duplicate: false };
  }
}

/** Keeps only what processing needs; drops sender account numbers and customer details. */
function summarise(event: HePaidEvent): Record<string, unknown> {
  const data = event.data ?? {};
  const txn = (data.transaction ?? {}) as Record<string, unknown>;
  const wallet = (data.wallet ?? {}) as Record<string, unknown>;
  const sender = (txn.sender ?? null) as Record<string, unknown> | null;
  return {
    mode: event.mode ?? null,
    transaction:
      event.type === 'wallet.credited'
        ? {
            id: txn.id ?? null,
            reference: txn.reference ?? null,
            status: txn.status ?? null,
            amountPaid: txn.amountPaid ?? null,
            fee: txn.fee ?? null,
            feePaidBy: txn.feePaidBy ?? null,
            paidAt: txn.paidAt ?? null,
            senderName: sender?.accountName ?? null,
          }
        : null,
    wallet:
      event.type === 'wallet.credited'
        ? { reference: wallet.reference ?? null }
        : null,
    // Transfer events are handled in the transfer reconciler (Task 5).
    transfer: event.type?.startsWith('transfer.')
      ? { reference: data.reference ?? null, status: data.status ?? null }
      : null,
  };
}
