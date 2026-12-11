import { HttpStatus, Injectable } from '@nestjs/common';
import type { Beneficiary, SplitRule } from '../generated/prisma/client.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { FieldEncryptionService } from '../common/crypto/field-encryption.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { maskTail } from '../common/masking.js';
import type { RequestMeta } from '../common/request-meta.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nextExpectedSalaryDate } from '../users/salary-date.js';
import { linkedRuleDto } from '../wallets/wallets.service.js';
import { BanksService } from './banks.service.js';
import type {
  BeneficiaryDetailDto,
  BeneficiaryDto,
  CreateBeneficiaryDto,
  UpdateBeneficiaryDto,
} from './beneficiary.dto.js';

/** How a beneficiary appears on Transaction.destinationType. */
export const BENEFICIARY_PARTY = 'BENEFICIARY';

const OPEN_STATUSES = ['PENDING', 'PROCESSING'] as const;

type BeneficiaryWithRule = Beneficiary & {
  splitRules: SplitRule[];
  user: { expectedSalaryDay: number | null };
};

/**
 * Saved bank accounts for transfers. Every beneficiary has passed the
 * provider's name enquiry (there is no unverified state); the account number
 * is encrypted at rest and only ever returned masked. Removal is a soft
 * delete so transfer history keeps its destination.
 */
@Injectable()
export class BeneficiariesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly banks: BanksService,
    private readonly crypto: FieldEncryptionService,
    private readonly audit: AuditService,
  ) {}

  private readonly include = {
    splitRules: { where: { deletedAt: null } },
    user: { select: { expectedSalaryDay: true } },
  } as const;

  async create(
    userId: string,
    dto: CreateBeneficiaryDto,
    meta: RequestMeta,
  ): Promise<BeneficiaryDto> {
    // Resolved again here: the client's earlier lookup is never trusted.
    const account = await this.banks.resolve(dto.bankCode, dto.accountNumber);
    const created = await this.prisma.$transaction(async (tx) => {
      const b = await tx.beneficiary.create({
        data: {
          userId,
          // Without a label, the bank's account name (cut to the label limit).
          name:
            dto.name ??
            (account.accountName.trim().slice(0, 60) || 'Beneficiary'),
          category: dto.category,
          bankCode: account.bankCode,
          bankName: account.bankName,
          accountNumberEncrypted: this.crypto.encrypt(account.accountNumber),
          accountNumberMasked: maskTail(account.accountNumber),
          accountName: account.accountName,
          narration: dto.narration || null,
          resolvedAt: new Date(),
        },
        include: this.include,
      });
      await this.audit.record(
        {
          action: AuditAction.BENEFICIARY_CREATED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'Beneficiary',
          targetId: b.id,
          meta,
          metadata: {
            bankCode: b.bankCode,
            accountNumberMasked: b.accountNumberMasked,
          },
        },
        tx,
      );
      return b;
    });
    return this.toDto(created);
  }

  async list(
    userId: string,
    skip: number,
    take: number,
  ): Promise<{ items: BeneficiaryDto[]; total: number }> {
    const where = { userId, deletedAt: null };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.beneficiary.findMany({
        where,
        include: this.include,
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        skip,
        take,
      }),
      this.prisma.beneficiary.count({ where }),
    ]);
    const totals = await this.totalsSent(
      userId,
      rows.map((b) => b.id),
    );
    return {
      items: rows.map((b) => this.toDto(b, new Date(), totals.get(b.id))),
      total,
    };
  }

  /** Successful transfers per beneficiary (kobo): "Total Allocated". */
  private async totalsSent(
    userId: string,
    ids: string[],
  ): Promise<Map<string, bigint>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.transaction.groupBy({
      by: ['destinationId'],
      where: {
        userId,
        type: 'BENEFICIARY_TRANSFER',
        status: 'SUCCESSFUL',
        destinationType: BENEFICIARY_PARTY,
        destinationId: { in: ids },
      },
      _sum: { amount: true },
    });
    return new Map(
      rows.map((r) => [r.destinationId ?? '', r._sum.amount ?? 0n]),
    );
  }

  async detail(userId: string, id: string): Promise<BeneficiaryDetailDto> {
    const b = await this.findOwned(userId, id);
    const where = {
      userId,
      type: 'BENEFICIARY_TRANSFER' as const,
      destinationType: BENEFICIARY_PARTY,
      destinationId: id,
    };
    const [sent, recent] = await this.prisma.$transaction([
      this.prisma.transaction.aggregate({
        where: { ...where, status: 'SUCCESSFUL' },
        _sum: { amount: true },
      }),
      this.prisma.transaction.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 10,
      }),
    ]);
    return Object.assign(this.toDto(b, new Date(), sent._sum.amount ?? 0n), {
      totalSent: sent._sum.amount ?? 0n,
      recentTransfers: recent.map((t) => ({
        id: t.id,
        reference: t.reference,
        amount: t.amount,
        fee: t.fee,
        status: t.status,
        description: t.description,
        createdAt: t.createdAt,
      })),
    });
  }

  /**
   * Name, category and narration change freely. A new bank code or account
   * number is checked with the bank again (both must be sent), and is refused
   * while a transfer to the old details is still in progress.
   */
  async update(
    userId: string,
    id: string,
    dto: UpdateBeneficiaryDto,
    meta: RequestMeta,
  ): Promise<BeneficiaryDto> {
    const current = await this.findOwned(userId, id);
    const changingAccount =
      dto.bankCode !== undefined || dto.accountNumber !== undefined;
    let account: Awaited<ReturnType<BanksService['resolve']>> | null = null;
    if (changingAccount) {
      if (dto.bankCode === undefined || dto.accountNumber === undefined) {
        throw AppException.validation({
          [dto.bankCode === undefined ? 'bankCode' : 'accountNumber']: [
            'bankCode and accountNumber must be sent together',
          ],
        });
      }
      account = await this.banks.resolve(dto.bankCode, dto.accountNumber);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (account) {
        // Under the row lock, so a transfer cannot start against the old details meanwhile.
        await tx.$queryRaw`SELECT id FROM "Beneficiary" WHERE id = ${id}::uuid FOR UPDATE`;
        const pending = await tx.transaction.count({
          where: {
            userId,
            destinationType: BENEFICIARY_PARTY,
            destinationId: id,
            status: { in: [...OPEN_STATUSES] },
          },
        });
        if (pending > 0) throw pendingTransfers();
      }
      const b = await tx.beneficiary.update({
        where: { id: current.id },
        data: {
          name: dto.name,
          category: dto.category,
          ...(dto.narration !== undefined && {
            narration: dto.narration || null,
          }),
          ...(account && {
            bankCode: account.bankCode,
            bankName: account.bankName,
            accountNumberEncrypted: this.crypto.encrypt(account.accountNumber),
            accountNumberMasked: maskTail(account.accountNumber),
            accountName: account.accountName,
            resolvedAt: new Date(),
          }),
        },
        include: this.include,
      });
      await this.audit.record(
        {
          action: AuditAction.BENEFICIARY_UPDATED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'Beneficiary',
          targetId: id,
          meta,
          metadata: {
            fields: Object.keys(dto).filter(
              (k) => dto[k as keyof UpdateBeneficiaryDto] !== undefined,
            ),
            accountChanged: Boolean(account),
          },
        },
        tx,
      );
      return b;
    });
    const totals = await this.totalsSent(userId, [id]);
    return this.toDto(updated, new Date(), totals.get(id));
  }

  /**
   * Soft delete: the beneficiary disappears from lists, its history stays.
   * Its split rule is deleted with it. Refused while a transfer to it is in progress.
   */
  async remove(userId: string, id: string, meta: RequestMeta): Promise<void> {
    await this.findOwned(userId, id);
    await this.prisma.$transaction(async (tx) => {
      // Lock the row so a concurrent update or delete waits for us.
      await tx.$queryRaw`SELECT id FROM "Beneficiary" WHERE id = ${id}::uuid FOR UPDATE`;
      const pending = await tx.transaction.count({
        where: {
          userId,
          destinationType: BENEFICIARY_PARTY,
          destinationId: id,
          status: { in: [...OPEN_STATUSES] },
        },
      });
      if (pending > 0) throw pendingTransfers();
      const now = new Date();
      const res = await tx.beneficiary.updateMany({
        where: { id, userId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (res.count === 0) throw AppException.notFound('Beneficiary');
      await this.audit.record(
        {
          action: AuditAction.BENEFICIARY_DELETED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'Beneficiary',
          targetId: id,
          meta,
        },
        tx,
      );
      const rules = await tx.splitRule.findMany({
        where: { beneficiaryId: id, deletedAt: null },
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
              reason: 'beneficiary_deleted',
              beneficiaryId: id,
              previousStatus: rule.status,
            },
          },
          tx,
        );
      }
    });
  }

  /** The caller's live beneficiary, or 404 (also for other users' and deleted ones). */
  async findOwned(userId: string, id: string): Promise<BeneficiaryWithRule> {
    const b = await this.prisma.beneficiary.findFirst({
      where: { id, userId, deletedAt: null },
      include: this.include,
    });
    if (!b) throw AppException.notFound('Beneficiary');
    return b;
  }

  toDto(
    b: BeneficiaryWithRule,
    now = new Date(),
    totalAllocated = 0n,
  ): BeneficiaryDto {
    const rule = b.splitRules[0];
    const day = b.user.expectedSalaryDay;
    return {
      id: b.id,
      name: b.name,
      category: b.category,
      bankCode: b.bankCode,
      bankName: b.bankName,
      accountNumberMasked: b.accountNumberMasked,
      accountName: b.accountName,
      narration: b.narration,
      linkedRule: linkedRuleDto(rule),
      totalAllocated,
      nextSplitDate:
        rule?.status === 'ACTIVE' && day
          ? nextExpectedSalaryDate(day, now)
          : null,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  }
}

function pendingTransfers(): AppException {
  return new AppException(
    ErrorCode.BENEFICIARY_HAS_PENDING_TRANSFERS,
    'A transfer to this beneficiary is still in progress. Try again once it completes.',
    HttpStatus.CONFLICT,
  );
}
