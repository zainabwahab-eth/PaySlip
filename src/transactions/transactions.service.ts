import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Prisma, Transaction } from '../generated/prisma/client.js';
import type { TransactionStatus } from '../generated/prisma/enums.js';
import { allowedFrom, FINAL_STATUSES } from './transaction-status.js';

type Tx = Prisma.TransactionClient;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Human-friendly unique reference, e.g. PS20261211K3F9Q2ZD (date in UTC). */
export function newTransactionReference(now = new Date()): string {
  const bytes = randomBytes(8);
  const suffix = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join(
    '',
  );
  return `PS${now.toISOString().slice(0, 10).replaceAll('-', '')}${suffix}`;
}

export type TransitionResult =
  | { changed: true; transaction: Transaction }
  | { changed: false; current: TransactionStatus };

@Injectable()
export class TransactionsService {
  create(
    tx: Tx,
    data: Omit<Prisma.TransactionUncheckedCreateInput, 'reference'>,
  ): Promise<Transaction> {
    return tx.transaction.create({
      data: { ...data, reference: newTransactionReference() },
    });
  }

  /**
   * Moves a transaction to `to` only if its current status allows it. The
   * check and the update are one conditional UPDATE, so a late or duplicate
   * provider event can never move a final status backwards.
   */
  async transition(
    tx: Tx,
    id: string,
    to: TransactionStatus,
    extra: Omit<Prisma.TransactionUpdateManyMutationInput, 'status'> = {},
  ): Promise<TransitionResult> {
    const result = await tx.transaction.updateMany({
      where: { id, status: { in: allowedFrom(to) } },
      data: {
        ...extra,
        status: to,
        ...(FINAL_STATUSES.includes(to) && { completedAt: new Date() }),
      },
    });
    if (result.count === 1) {
      return {
        changed: true,
        transaction: await tx.transaction.findUniqueOrThrow({ where: { id } }),
      };
    }
    const current = await tx.transaction.findUniqueOrThrow({
      where: { id },
      select: { status: true },
    });
    return { changed: false, current: current.status };
  }
}
