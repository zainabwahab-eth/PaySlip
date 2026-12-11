import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { TransactionType } from '../generated/prisma/enums.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import {
  endOfLagosDate,
  formatLagosDateTime,
  startOfLagosDate,
} from '../common/lagos-time.js';
import { maskTail } from '../common/masking.js';
import { formatNaira } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { describeFailure } from '../transfers/transfers.service.js';
import type {
  CounterpartyDto,
  ReceiptDto,
  ReceiptPartyDto,
  TransactionDetailDto,
  TransactionDto,
  TransactionListQueryDto,
} from './transaction.dto.js';
import {
  directionOf,
  TYPES_BY_GROUP,
  nextStep,
  receiptTitle,
  statusLabel,
  TYPES_BY_DIRECTION,
} from './transaction-view.js';

type Row = Prisma.TransactionGetPayload<{
  include: { salaryPayment: { select: { senderName: true } } };
}>;

/** The list item as a plain object type (the DTO classes only describe the shape). */
type TransactionView = { [K in keyof TransactionDto]: TransactionDto[K] };

interface Party {
  name: string;
  category: string;
}
interface Names {
  wallets: Map<string, Party>;
  beneficiaries: Map<string, Party>;
}

/** Read side of transactions: history, detail and receipts (PRD FR-22, FR-23). */
@Injectable()
export class TransactionQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    q: TransactionListQueryDto,
  ): Promise<{ items: TransactionDto[]; total: number }> {
    const where = this.where(userId, q);
    const [rows, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        include: { salaryPayment: { select: { senderName: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.transaction.count({ where }),
    ]);
    return { items: await this.toDtos(rows), total };
  }

  /** The newest few, for the dashboard. */
  async recent(userId: string, take: number): Promise<TransactionDto[]> {
    const rows = await this.prisma.transaction.findMany({
      where: { userId },
      include: { salaryPayment: { select: { senderName: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
    return this.toDtos(rows);
  }

  async detail(
    userId: string,
    reference: string,
  ): Promise<TransactionDetailDto> {
    const t = await this.prisma.transaction.findFirst({
      where: { reference, userId },
      include: {
        salaryPayment: {
          select: {
            senderName: true,
            receivedAt: true,
            payCycle: true,
            source: true,
          },
        },
        allocation: { include: { execution: true } },
        transfer: true,
      },
    });
    if (!t) throw notFound();

    // Fees and returns are their own transactions; they point at the transfer by its provider reference.
    const linked =
      !t.transfer &&
      t.providerReference &&
      (t.type === 'FEE' || t.type === 'REVERSAL')
        ? await this.prisma.transfer.findFirst({
            where: { reference: t.providerReference, userId },
            include: { allocation: { include: { execution: true } } },
          })
        : null;
    const transfer = t.transfer ?? linked;
    const allocation = t.allocation ?? linked?.allocation ?? null;

    const [dto] = await this.toDtos([t]);
    const reason = t.failureReason ?? transfer?.failureReason ?? null;
    const unsuccessful = t.status === 'FAILED' || t.status === 'REVERSED';
    return {
      ...dto,
      providerReference: t.providerReference,
      failureReason: unsuccessful && reason ? describeFailure(reason) : null,
      nextStep: nextStep(
        t.type,
        t.status,
        t.transfer?.outcomeUncertain ?? false,
      ),
      receiptAvailable: t.status === 'SUCCESSFUL',
      split: allocation
        ? {
            executionId: allocation.executionId,
            executionReference: allocation.execution.reference,
            trigger: allocation.execution.trigger,
            ruleId: allocation.ruleId,
            ruleName: allocation.ruleName,
          }
        : null,
      transfer: transfer
        ? {
            status: transfer.status,
            bankName: transfer.bankName,
            accountNumberMasked: transfer.accountNumberMasked,
            accountName: transfer.accountName,
            narration: transfer.narration,
            submittedAt: transfer.submittedAt,
            reversedAt: transfer.reversedAt,
          }
        : null,
      salary: t.salaryPayment
        ? {
            senderName: t.salaryPayment.senderName,
            receivedAt: t.salaryPayment.receivedAt,
            payCycle: t.salaryPayment.payCycle,
            source: t.salaryPayment.source,
          }
        : null,
    };
  }

  async receipt(userId: string, reference: string): Promise<ReceiptDto> {
    const [detail, user] = await Promise.all([
      this.detail(userId, reference),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          firstName: true,
          lastName: true,
          salaryAccount: { select: { bankName: true, accountNumber: true } },
        },
      }),
    ]);
    if (detail.status !== 'SUCCESSFUL' || !detail.completedAt) {
      throw new AppException(
        ErrorCode.RECEIPT_UNAVAILABLE,
        'Receipts are only available for successful transactions.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { status: detail.status },
      );
    }
    const sa = user.salaryAccount;
    const me: ReceiptPartyDto = {
      name: `${user.firstName} ${user.lastName}`,
      detail:
        sa?.accountNumber && sa.bankName
          ? `${sa.bankName} ${maskTail(sa.accountNumber)} (PaySplit salary account)`
          : 'PaySplit salary account',
    };
    const other: ReceiptPartyDto = {
      name: detail.counterparty.name,
      detail: detail.transfer
        ? `${detail.transfer.bankName} ${detail.transfer.accountNumberMasked}`
        : detail.counterparty.type === 'WALLET'
          ? 'PaySplit wallet'
          : detail.counterparty.type === 'PROVIDER'
            ? 'Bank transfer charge'
            : null,
    };
    const incoming =
      detail.direction === 'IN' || detail.type === 'WALLET_TO_SALARY';
    const total = detail.amount + detail.fee;
    return {
      reference: detail.reference,
      title: receiptTitle(detail.type),
      type: detail.type,
      status: detail.status,
      amount: detail.amount,
      fee: detail.fee,
      total,
      totalFormatted: formatNaira(total),
      currency: detail.currency,
      from: incoming ? other : me,
      to: incoming ? me : other,
      description: detail.description,
      providerReference: detail.providerReference,
      completedAt: detail.completedAt,
      completedAtLocal: formatLagosDateTime(detail.completedAt),
    };
  }

  // ---------------------------------------------------------------- helpers

  private where(
    userId: string,
    q: TransactionListQueryDto,
  ): Prisma.TransactionWhereInput {
    if (q.from && q.to && q.from > q.to) {
      throw new AppException(
        ErrorCode.INVALID_DATE_RANGE,
        '`from` must be on or before `to`.',
        HttpStatus.BAD_REQUEST,
      );
    }
    // With a wallet or beneficiary, IN/OUT are relative to it (money into the
    // wallet is INTERNAL for the user but IN for the wallet's activity tab).
    const relative = Boolean(q.walletId || q.beneficiaryId);
    let types: TransactionType[] | undefined =
      q.direction && !(relative && q.direction !== 'INTERNAL')
        ? TYPES_BY_DIRECTION[q.direction]
        : undefined;
    if (q.group && q.group !== 'all') {
      const inGroup = TYPES_BY_GROUP[q.group];
      types = types ? types.filter((t) => inGroup.includes(t)) : inGroup;
    }
    if (q.type) types = types ? types.filter((t) => t === q.type) : [q.type];

    const and: Prisma.TransactionWhereInput[] = [];
    const into = (kind: string, id: string) => ({
      destinationType: kind,
      destinationId: id,
    });
    const outOf = (kind: string, id: string) => ({
      sourceType: kind,
      sourceId: id,
    });
    for (const [kind, id] of [
      ['WALLET', q.walletId],
      ['BENEFICIARY', q.beneficiaryId],
    ] as const) {
      if (!id) continue;
      // A wallet receives allocations (IN) and pays out to salary (OUT); a
      // beneficiary receives transfers (OUT from the user) and returns them (IN).
      const inbound = kind === 'WALLET' ? into(kind, id) : outOf(kind, id);
      const outbound = kind === 'WALLET' ? outOf(kind, id) : into(kind, id);
      and.push(
        q.direction === 'IN'
          ? inbound
          : q.direction === 'OUT'
            ? outbound
            : { OR: [inbound, outbound] },
      );
    }
    if (q.q) {
      and.push({
        OR: [
          { reference: { contains: q.q, mode: 'insensitive' } },
          { description: { contains: q.q, mode: 'insensitive' } },
        ],
      });
    }
    return {
      userId,
      ...(types && { type: { in: types } }),
      ...(q.status && { status: q.status }),
      ...((q.from || q.to) && {
        createdAt: {
          ...(q.from && { gte: startOfLagosDate(q.from) }),
          ...(q.to && { lt: endOfLagosDate(q.to) }),
        },
      }),
      ...(and.length && { AND: and }),
    };
  }

  private async toDtos(rows: Row[]): Promise<TransactionView[]> {
    const names = await this.names(rows);
    return rows.map((t) => ({
      reference: t.reference,
      type: t.type,
      status: t.status,
      statusLabel: statusLabel(t.status),
      direction: directionOf(t.type),
      amount: t.amount,
      fee: t.fee,
      currency: t.currency,
      description: t.description,
      counterparty: counterparty(t, names),
      createdAt: t.createdAt,
      completedAt: t.completedAt,
    }));
  }

  /** Wallet and beneficiary names in two queries (deleted ones included: history outlives them). */
  private async names(rows: Row[]): Promise<Names> {
    const ids = (kind: string) => [
      ...new Set(
        rows.flatMap((r) => [
          ...(r.sourceType === kind && r.sourceId ? [r.sourceId] : []),
          ...(r.destinationType === kind && r.destinationId
            ? [r.destinationId]
            : []),
        ]),
      ),
    ];
    const walletIds = ids('WALLET');
    const beneficiaryIds = ids('BENEFICIARY');
    const [wallets, beneficiaries] = await Promise.all([
      walletIds.length
        ? this.prisma.wallet.findMany({
            where: { id: { in: walletIds } },
            select: { id: true, name: true, category: true },
          })
        : [],
      beneficiaryIds.length
        ? this.prisma.beneficiary.findMany({
            where: { id: { in: beneficiaryIds } },
            select: { id: true, name: true, category: true },
          })
        : [],
    ]);
    return {
      wallets: new Map(
        wallets.map((w) => [w.id, { name: w.name, category: w.category }]),
      ),
      beneficiaries: new Map(
        beneficiaries.map((b) => [
          b.id,
          { name: b.name, category: b.category },
        ]),
      ),
    };
  }
}

function counterparty(t: Row, n: Names): CounterpartyDto {
  switch (t.type) {
    case 'SALARY_IN':
      return {
        type: 'EXTERNAL',
        id: null,
        name: t.salaryPayment?.senderName ?? 'Salary',
        category: 'SALARY',
      };
    case 'WALLET_ALLOCATION':
      return wallet(t.destinationId, n);
    case 'WALLET_TO_SALARY':
      return wallet(t.sourceId, n);
    case 'BENEFICIARY_TRANSFER':
      return beneficiary(t.destinationId, n);
    case 'REVERSAL':
      return beneficiary(t.sourceId, n);
    case 'FEE':
      return {
        type: 'PROVIDER',
        id: null,
        name: 'Transfer fee',
        category: 'FEES',
      };
  }
}

const wallet = (id: string | null, n: Names): CounterpartyDto => {
  const p = id ? n.wallets.get(id) : undefined;
  return {
    type: 'WALLET',
    id,
    name: p?.name ?? 'Wallet',
    category: p?.category ?? null,
  };
};
const beneficiary = (id: string | null, n: Names): CounterpartyDto => {
  const p = id ? n.beneficiaries.get(id) : undefined;
  return {
    type: 'BENEFICIARY',
    id,
    name: p?.name ?? 'Beneficiary',
    category: p?.category ?? null,
  };
};

function notFound(): AppException {
  return new AppException(
    ErrorCode.NOT_FOUND,
    'Transaction not found.',
    HttpStatus.NOT_FOUND,
  );
}
