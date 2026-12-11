import { Injectable } from '@nestjs/common';
import type { LedgerAccount, Posting } from '../generated/prisma/client.js';
import { Prisma } from '../generated/prisma/client.js';
import type {
  LedgerAccountType,
  PostingKind,
} from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  applyEntries,
  assertBalanced,
  type EntryInput,
} from './ledger-rules.js';

export const PROVIDER_CLEARING_CODE = 'system:provider_clearing';

export interface PostInput {
  kind: PostingKind;
  transactionId?: string;
  description?: string;
  entries: EntryInput[];
}

type Tx = Prisma.TransactionClient;

/**
 * The only way money moves in PaySplit. Every posting:
 * - must be made inside the caller's database transaction (so the ledger and
 *   the business records commit or roll back together);
 * - sums to zero (invariant 1);
 * - locks the accounts it touches (`FOR UPDATE`, in a fixed order so two
 *   postings cannot deadlock) and refuses to take a user balance below zero
 *   (invariant 2; a CHECK constraint backs this up);
 * - is append-only (invariant 4; database triggers refuse updates/deletes).
 * Cached balances are updated in the same transaction as the entries.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async post(tx: Tx, input: PostInput): Promise<Posting> {
    assertBalanced(input.entries);
    const ids = [...new Set(input.entries.map((e) => e.accountId))].sort();
    const rows = await tx.$queryRaw<
      { id: string; type: LedgerAccountType; balance: bigint }[]
    >`
      SELECT id, type, balance FROM "LedgerAccount"
      WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY id
      FOR UPDATE`;
    const accounts = new Map(
      rows.map((r) => [r.id, { type: r.type, balance: BigInt(r.balance) }]),
    );
    const balances = applyEntries(accounts, input.entries);

    const posting = await tx.posting.create({
      data: {
        kind: input.kind,
        transactionId: input.transactionId,
        description: input.description,
        entries: {
          create: input.entries.map((e) => ({
            ledgerAccountId: e.accountId,
            amount: e.amount,
          })),
        },
      },
    });
    for (const [id, balance] of balances) {
      await tx.ledgerAccount.update({ where: { id }, data: { balance } });
    }
    return posting;
  }

  // ---------------------------------------------------------------- accounts

  providerClearing(tx: Tx): Promise<LedgerAccount> {
    return tx.ledgerAccount.upsert({
      where: { code: PROVIDER_CLEARING_CODE },
      create: { code: PROVIDER_CLEARING_CODE, type: 'PROVIDER_CLEARING' },
      update: {},
    });
  }

  userSalary(tx: Tx, userId: string): Promise<LedgerAccount> {
    return this.userAccount(tx, userId, 'USER_SALARY', `user:${userId}:salary`);
  }

  userPayoutPending(tx: Tx, userId: string): Promise<LedgerAccount> {
    return this.userAccount(
      tx,
      userId,
      'USER_PAYOUT_PENDING',
      `user:${userId}:payout_pending`,
    );
  }

  userWallet(tx: Tx, userId: string, walletId: string): Promise<LedgerAccount> {
    return tx.ledgerAccount.upsert({
      where: { code: `wallet:${walletId}` },
      create: {
        code: `wallet:${walletId}`,
        type: 'USER_WALLET',
        userId,
        walletId,
      },
      update: {},
    });
  }

  private userAccount(
    tx: Tx,
    userId: string,
    type: LedgerAccountType,
    code: string,
  ): Promise<LedgerAccount> {
    return tx.ledgerAccount.upsert({
      where: { code },
      create: { code, type, userId },
      update: {},
    });
  }

  // ---------------------------------------------------------------- balances

  /** Cached balance (kept in step with the entries). */
  async balance(accountId: string): Promise<bigint> {
    const a = await this.prisma.ledgerAccount.findUniqueOrThrow({
      where: { id: accountId },
    });
    return a.balance;
  }

  /** Balance recomputed from the entries, for checks and reconciliation. */
  async balanceFromEntries(accountId: string): Promise<bigint> {
    const r = await this.prisma.ledgerEntry.aggregate({
      where: { ledgerAccountId: accountId },
      _sum: { amount: true },
    });
    return r._sum.amount ?? 0n;
  }

  /** All of a user's ledger balances by type (USER_WALLET summed across wallets). */
  async userBalances(
    userId: string,
  ): Promise<Record<'salary' | 'wallets' | 'payoutPending', bigint>> {
    const rows = await this.prisma.ledgerAccount.findMany({
      where: { userId },
    });
    const sum = (t: LedgerAccountType) =>
      rows.filter((r) => r.type === t).reduce((s, r) => s + r.balance, 0n);
    return {
      salary: sum('USER_SALARY'),
      wallets: sum('USER_WALLET'),
      payoutPending: sum('USER_PAYOUT_PENDING'),
    };
  }
}
