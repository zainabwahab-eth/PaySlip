import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { Job } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  backoffMs,
  IDEMPOTENCY_RETENTION_MS,
  JOB_RETENTION_MS,
  STALE_LOCK_MS,
  TICK_BUDGET_MS,
} from './job-rules.js';

export const JobType = {
  POLL_SALARY_CREDITS: 'POLL_SALARY_CREDITS',
  PROCESS_SALARY_PAYMENT: 'PROCESS_SALARY_PAYMENT',
  PROCESS_WEBHOOK_EVENT: 'PROCESS_WEBHOOK_EVENT',
  RECONCILE_PENDING_TRANSFERS: 'RECONCILE_PENDING_TRANSFERS',
  EXECUTE_TRANSFER: 'EXECUTE_TRANSFER',
  RECONCILE_TRANSFER: 'RECONCILE_TRANSFER',
  PROVISION_SALARY_ACCOUNT: 'PROVISION_SALARY_ACCOUNT',
  SEND_EMAIL: 'SEND_EMAIL',
} as const;
export type JobType = (typeof JobType)[keyof typeof JobType];

export type JobHandler = (
  payload: Record<string, unknown>,
  job: Job,
) => Promise<void>;

export interface EnqueueOptions {
  /** Enqueueing the same key twice does nothing. */
  uniqueKey?: string;
  runAt?: Date;
  maxAttempts?: number;
}

export interface TickSummary {
  enqueued: string[];
  ran: number;
  succeeded: number;
  failed: number;
  retried: number;
  durationMs: number;
}

/** Recurring jobs the tick schedules each minute (when a handler is registered). */
const RECURRING: JobType[] = [
  JobType.POLL_SALARY_CREDITS,
  JobType.RECONCILE_PENDING_TRANSFERS,
];

/**
 * A database-backed job queue for Cloud Run, where nothing runs between
 * requests: Cloud Scheduler calls the tick every minute, and the tick runs
 * due jobs. Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so overlapping
 * ticks never run the same job twice. Handlers must be idempotent: a job can
 * run again after a crash or a timeout.
 */
@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<string, JobHandler>();

  constructor(private readonly prisma: PrismaService) {}

  register(type: JobType, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  /** Enqueue, optionally inside the caller's transaction (so the job exists only if the work committed). */
  async enqueue(
    type: JobType,
    payload: Record<string, unknown>,
    opts: EnqueueOptions = {},
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    await tx.job.createMany({
      data: [
        {
          type,
          payload: payload as Prisma.InputJsonObject,
          uniqueKey: opts.uniqueKey,
          runAt: opts.runAt,
          maxAttempts: opts.maxAttempts,
        },
      ],
      skipDuplicates: true,
    });
  }

  async tick(now = new Date()): Promise<TickSummary> {
    const started = Date.now();
    const summary: TickSummary = {
      enqueued: [],
      ran: 0,
      succeeded: 0,
      failed: 0,
      retried: 0,
      durationMs: 0,
    };

    // Jobs left RUNNING by a worker that died go back to the queue.
    await this.prisma.job.updateMany({
      where: {
        status: 'RUNNING',
        lockedAt: { lt: new Date(now.getTime() - STALE_LOCK_MS) },
      },
      data: {
        status: 'PENDING',
        lockedAt: null,
        lastError: 'worker lost; requeued',
      },
    });

    // Housekeeping: finished jobs are kept for a week for inspection, then pruned
    // (the recurring poll alone adds one row a minute).
    await this.prisma.job.deleteMany({
      where: {
        status: { in: ['SUCCEEDED', 'FAILED'] },
        completedAt: { lt: new Date(now.getTime() - JOB_RETENTION_MS) },
      },
    });
    await this.prisma.idempotencyRecord.deleteMany({
      where: {
        createdAt: { lt: new Date(now.getTime() - IDEMPOTENCY_RETENTION_MS) },
      },
    });

    for (const type of RECURRING) {
      if (!this.handlers.has(type)) continue;
      if (await this.enqueueIfIdle(type)) summary.enqueued.push(type);
    }

    while (Date.now() - started < TICK_BUDGET_MS) {
      const batch = await this.claim(5);
      if (!batch.length) break;
      for (const job of batch) {
        summary.ran++;
        const outcome = await this.run(job);
        summary[outcome]++;
      }
    }
    summary.durationMs = Date.now() - started;
    return summary;
  }

  /**
   * Enqueues a recurring job unless one of that type is already waiting or
   * running. A transaction-scoped advisory lock makes the check-and-insert
   * atomic across overlapping ticks.
   */
  private async enqueueIfIdle(type: JobType): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`job:${type}`}, 0))) AS lock`;
      const active = await tx.job.count({
        where: { type, status: { in: ['PENDING', 'RUNNING'] } },
      });
      if (active > 0) return false;
      await tx.job.create({ data: { type, maxAttempts: 1 } });
      return true;
    });
  }

  /** Runs one specific job now if it is due (used to kick work right after a request). */
  async runNow(uniqueKey: string): Promise<void> {
    const [job] = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Job" WHERE "uniqueKey" = ${uniqueKey} AND status = 'PENDING' AND "runAt" <= now()
        FOR UPDATE SKIP LOCKED`;
      if (!rows.length) return [];
      return [await this.markRunning(tx, rows[0].id)];
    });
    if (job) await this.run(job);
  }

  private async claim(limit: number): Promise<Job[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Job"
        WHERE status = 'PENDING' AND "runAt" <= now()
        ORDER BY "runAt"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      const jobs: Job[] = [];
      for (const r of rows) jobs.push(await this.markRunning(tx, r.id));
      return jobs;
    });
  }

  private markRunning(tx: Prisma.TransactionClient, id: string): Promise<Job> {
    return tx.job.update({
      where: { id },
      data: {
        status: 'RUNNING',
        lockedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
  }

  private async run(job: Job): Promise<'succeeded' | 'failed' | 'retried'> {
    const handler = this.handlers.get(job.type);
    try {
      if (!handler) throw new Error(`No handler for job type ${job.type}`);
      await handler((job.payload ?? {}) as Record<string, unknown>, job);
      await this.prisma.job.update({
        where: { id: job.id },
        data: {
          status: 'SUCCEEDED',
          completedAt: new Date(),
          lockedAt: null,
          lastError: null,
        },
      });
      return 'succeeded';
    } catch (err) {
      const message = (err as Error).message?.slice(0, 500) ?? 'unknown error';
      const final = job.attempts >= job.maxAttempts;
      this.logger.warn(
        {
          jobId: job.id,
          type: job.type,
          attempt: job.attempts,
          final,
          err: message,
        },
        'Job failed',
      );
      await this.prisma.job.update({
        where: { id: job.id },
        data: final
          ? {
              status: 'FAILED',
              lastError: message,
              lockedAt: null,
              completedAt: new Date(),
            }
          : {
              status: 'PENDING',
              lastError: message,
              lockedAt: null,
              runAt: new Date(Date.now() + backoffMs(job.attempts)),
            },
      });
      return final ? 'failed' : 'retried';
    }
  }
}
