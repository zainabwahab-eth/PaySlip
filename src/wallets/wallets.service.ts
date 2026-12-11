import { HttpStatus, Injectable } from '@nestjs/common';
import type { SplitRule, Wallet } from '../generated/prisma/client.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { InsufficientBalanceError } from '../ledger/ledger-rules.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { TransactionsService } from '../transactions/transactions.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import type { RequestMeta } from '../common/request-meta.js';
import type {
  CreateWalletDto,
  LinkedRuleDto,
  MoveToSalaryDto,
  UpdateWalletDto,
  WalletActivityDto,
  WalletDetailDto,
  WalletDto,
  WalletMoveDto,
} from './wallet.dto.js';
import { targetProgressPercent, targetRemaining } from './wallet-rules.js';

/** How a wallet appears on Transaction.sourceType / destinationType. */
export const WALLET_PARTY = 'WALLET';

const OPEN_STATUSES = ['PENDING', 'PROCESSING'] as const;

type WalletWithRule = Wallet & {
  ledgerAccount: { balance: bigint } | null;
  splitRules: SplitRule[];
};

export function linkedRuleDto(
  rule: SplitRule | undefined,
): LinkedRuleDto | null {
  if (!rule) return null;
  return {
    id: rule.id,
    name: rule.name,
    method: rule.method,
    fixedAmount: rule.fixedAmount,
    percentageBps: rule.percentageBps,
    priority: rule.priority,
    status: rule.status,
    updatedAt: rule.updatedAt,
  };
}

/**
 * Internal Wallets: ledger-only sub-accounts of the user's salary account.
 * Every query is scoped to the caller; another user's wallet is a 404.
 */
@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly transactions: TransactionsService,
  ) {}

  private readonly include = {
    ledgerAccount: { select: { balance: true } },
    splitRules: { where: { deletedAt: null } },
  } as const;

  async create(userId: string, dto: CreateWalletDto): Promise<WalletDto> {
    const wallet = await this.prisma.$transaction(async (tx) => {
      const w = await tx.wallet.create({
        data: {
          userId,
          name: dto.name,
          category: dto.category,
          targetAmount:
            dto.targetAmount === undefined ? null : BigInt(dto.targetAmount),
          description: dto.description || null,
          color: dto.accentColor ?? null,
        },
      });
      // A new wallet starts at zero: its ledger account has no entries.
      await this.ledger.userWallet(tx, userId, w.id);
      return tx.wallet.findUniqueOrThrow({
        where: { id: w.id },
        include: this.include,
      });
    });
    return this.toDto(wallet);
  }

  async list(
    userId: string,
    status: 'active' | 'archived',
    skip: number,
    take: number,
  ): Promise<{ items: WalletDto[]; total: number }> {
    const where = {
      userId,
      status: status === 'active' ? ('ACTIVE' as const) : ('ARCHIVED' as const),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.wallet.findMany({
        where,
        include: this.include,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.wallet.count({ where }),
    ]);
    return { items: rows.map((w) => this.toDto(w)), total };
  }

  async detail(userId: string, id: string): Promise<WalletDetailDto> {
    const wallet = await this.findOwned(userId, id);
    const party = {
      OR: [
        { destinationType: WALLET_PARTY, destinationId: id },
        { sourceType: WALLET_PARTY, sourceId: id },
      ],
    };
    const [allocated, movedOut, pendingIn, pendingOut, recent] =
      await this.prisma.$transaction([
        this.prisma.transaction.aggregate({
          where: {
            userId,
            type: 'WALLET_ALLOCATION',
            status: 'SUCCESSFUL',
            destinationType: WALLET_PARTY,
            destinationId: id,
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            type: 'WALLET_TO_SALARY',
            status: 'SUCCESSFUL',
            sourceType: WALLET_PARTY,
            sourceId: id,
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            status: { in: [...OPEN_STATUSES] },
            destinationType: WALLET_PARTY,
            destinationId: id,
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            status: { in: [...OPEN_STATUSES] },
            sourceType: WALLET_PARTY,
            sourceId: id,
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.findMany({
          where: { userId, ...party },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10,
        }),
      ]);
    return Object.assign(this.toDto(wallet), {
      totalAllocated: allocated._sum.amount ?? 0n,
      totalMovedToSalary: movedOut._sum.amount ?? 0n,
      pendingAmount:
        (pendingIn._sum.amount ?? 0n) + (pendingOut._sum.amount ?? 0n),
      recentActivity: recent.map((t): WalletActivityDto => ({
        id: t.id,
        reference: t.reference,
        type: t.type,
        direction:
          t.destinationType === WALLET_PARTY && t.destinationId === id
            ? 'IN'
            : 'OUT',
        amount: t.amount,
        status: t.status,
        description: t.description,
        createdAt: t.createdAt,
      })),
    });
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateWalletDto,
  ): Promise<WalletDto> {
    await this.findOwned(userId, id, { activeOnly: true });
    const wallet = await this.prisma.wallet.update({
      where: { id },
      data: {
        name: dto.name,
        category: dto.category,
        ...(dto.targetAmount !== undefined && {
          targetAmount:
            dto.targetAmount === null ? null : BigInt(dto.targetAmount),
        }),
        ...(dto.description !== undefined && {
          description: dto.description || null,
        }),
        ...(dto.accentColor !== undefined && { color: dto.accentColor }),
      },
      include: this.include,
    });
    return this.toDto(wallet);
  }

  /**
   * Archives a wallet. Refused while it holds money or has movements that are
   * not final, so funds are never hidden (PRD FR-09). Its rule, if any, is
   * deleted with it (history kept). The ledger account stays, with a zero balance.
   */
  async archive(userId: string, id: string, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findFirst({
        where: { id, userId, status: 'ACTIVE' },
      });
      if (!wallet) throw AppException.notFound('Wallet');
      // Lock the wallet's ledger account so no allocation lands while we archive.
      const [locked] = await tx.$queryRaw<{ balance: bigint }[]>`
        SELECT balance FROM "LedgerAccount" WHERE "walletId" = ${id}::uuid FOR UPDATE`;
      const balance = locked ? BigInt(locked.balance) : 0n;
      const pending = await tx.transaction.count({
        where: {
          userId,
          status: { in: [...OPEN_STATUSES] },
          OR: [
            { destinationType: WALLET_PARTY, destinationId: id },
            { sourceType: WALLET_PARTY, sourceId: id },
          ],
        },
      });
      if (balance > 0n || pending > 0) {
        throw new AppException(
          ErrorCode.WALLET_NOT_EMPTY,
          'This wallet still holds money or has movements in progress. Move the balance out first.',
          HttpStatus.CONFLICT,
          { balance, pendingTransactions: pending },
        );
      }
      const now = new Date();
      await tx.wallet.update({
        where: { id },
        data: { status: 'ARCHIVED', archivedAt: now },
      });
      await this.audit.record(
        {
          action: AuditAction.WALLET_ARCHIVED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'Wallet',
          targetId: id,
          meta,
        },
        tx,
      );
      const rules = await tx.splitRule.findMany({
        where: { walletId: id, deletedAt: null },
      });
      for (const rule of rules) {
        await tx.splitRule.update({
          where: { id: rule.id },
          data: { deletedAt: now },
        });
        await this.audit.record(
          {
            action: AuditAction.SPLIT_RULE_DELETED,
            actorId: userId,
            actorRole: 'USER',
            targetType: 'SplitRule',
            targetId: rule.id,
            meta,
            metadata: {
              reason: 'wallet_archived',
              walletId: id,
              previousStatus: rule.status,
            },
          },
          tx,
        );
      }
    });
  }

  /**
   * Moves money from a wallet back to the unallocated salary balance. Both
   * are ledger accounts on the user's one salary account at the provider, so
   * nothing is sent to the bank: one posting, USER_WALLET -> USER_SALARY, in
   * one database transaction. The wallet's ledger account is locked first,
   * and the ledger refuses to take it below zero.
   */
  async moveToSalary(
    userId: string,
    id: string,
    dto: MoveToSalaryDto,
    meta: RequestMeta,
  ): Promise<WalletMoveDto> {
    const amount = BigInt(dto.amount);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const walletAccount = await this.ledger.userWallet(tx, userId, id);
        await tx.$queryRaw`SELECT id FROM "LedgerAccount" WHERE id = ${walletAccount.id}::uuid FOR UPDATE`;
        // Re-read under the lock: an archive running now waits for us, or we see it.
        const wallet = await tx.wallet.findFirst({
          where: { id, userId, status: 'ACTIVE' },
        });
        if (!wallet) throw AppException.notFound('Wallet');
        const [salary, salaryAccount] = await Promise.all([
          this.ledger.userSalary(tx, userId),
          tx.salaryAccount.findUnique({ where: { userId } }),
        ]);
        const txn = await this.transactions.create(tx, {
          userId,
          type: 'WALLET_TO_SALARY',
          status: 'SUCCESSFUL',
          amount,
          description: dto.note?.trim() || `Moved from ${wallet.name}`,
          sourceType: WALLET_PARTY,
          sourceId: id,
          destinationType: 'SALARY_ACCOUNT',
          destinationId: salaryAccount?.id,
          completedAt: new Date(),
        });
        await this.ledger.post(tx, {
          kind: 'WALLET_TO_SALARY',
          transactionId: txn.id,
          description: `Move ${txn.reference} from wallet to salary`,
          entries: [
            { accountId: walletAccount.id, amount: -amount },
            { accountId: salary.id, amount },
          ],
        });
        await this.audit.record(
          {
            action: AuditAction.WALLET_MOVED_TO_SALARY,
            actorId: userId,
            actorRole: 'USER',
            targetType: 'Wallet',
            targetId: id,
            meta,
            metadata: { amount: amount.toString(), reference: txn.reference },
          },
          tx,
        );
        const balances = await tx.ledgerAccount.findMany({
          where: { id: { in: [walletAccount.id, salary.id] } },
          select: { id: true, balance: true },
        });
        const balanceOf = (accountId: string) =>
          balances.find((b) => b.id === accountId)?.balance ?? 0n;
        return {
          reference: txn.reference,
          amount,
          walletBalance: balanceOf(walletAccount.id),
          salaryBalance: balanceOf(salary.id),
          createdAt: txn.createdAt,
        };
      });
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        throw new AppException(
          ErrorCode.INSUFFICIENT_FUNDS,
          'This wallet does not hold that much.',
          HttpStatus.UNPROCESSABLE_ENTITY,
          { available: err.available, requested: err.requested },
        );
      }
      throw err;
    }
  }

  /** The caller's wallet, or 404 (also for other users' wallets). */
  async findOwned(
    userId: string,
    id: string,
    opts: { activeOnly?: boolean } = {},
  ): Promise<WalletWithRule> {
    const wallet = await this.prisma.wallet.findFirst({
      where: {
        id,
        userId,
        ...(opts.activeOnly && { status: 'ACTIVE' as const }),
      },
      include: this.include,
    });
    if (!wallet) throw AppException.notFound('Wallet');
    return wallet;
  }

  toDto(w: WalletWithRule): WalletDto {
    const balance = w.ledgerAccount?.balance ?? 0n;
    return {
      id: w.id,
      name: w.name,
      category: w.category,
      description: w.description,
      accentColor: w.color,
      status: w.status,
      currency: 'NGN',
      balance,
      targetAmount: w.targetAmount,
      targetProgressPercent: targetProgressPercent(balance, w.targetAmount),
      targetRemaining: targetRemaining(balance, w.targetAmount),
      linkedRule: linkedRuleDto(w.splitRules[0]),
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
    };
  }
}
