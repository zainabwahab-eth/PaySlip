import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { endOfLagosDate, startOfLagosDate } from '../common/lagos-time.js';
import { maskTail } from '../common/masking.js';
import type { RequestMeta } from '../common/request-meta.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { ExecutionListQueryDto } from '../split-engine/split.dto.js';
import type {
  AdminOverviewDto,
  AdminSalaryPaymentDto,
  AdminUserDetailDto,
  AdminUserDto,
  AdminUserListQueryDto,
  SalaryTransactionDetailDto,
  SalaryTransactionDto,
  SalaryTransactionQueryDto,
  Fields,
} from './admin.dto.js';
import { notSplitText, payinEligibility } from './payin-rules.js';

const ELIGIBLE: Prisma.UserWhereInput = {
  emailVerifiedAt: { not: null },
  kycStatus: 'APPROVED',
  tier: 'TIER_2',
  salaryAccount: { status: 'ACTIVE' },
};

type UserRow = Prisma.UserGetPayload<{
  include: { salaryAccount: { select: { status: true } } };
}>;

type PaymentRow = Prisma.SalaryPaymentGetPayload<{
  include: {
    transaction: { select: { reference: true } };
    user: {
      select: { id: true; firstName: true; lastName: true; email: true };
    };
    splitExecutions: { select: { id: true; status: true } };
  };
}>;

/** Read-only admin views (PRD FR-30, FR-31). Customers only: administrators are never listed. */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly executions: ExecutionsService,
    private readonly audit: AuditService,
  ) {}

  async overview(): Promise<AdminOverviewDto> {
    const customers: Prisma.UserWhereInput = { role: 'USER' };
    const [total, verified, eligible, real, test, payments, runs] =
      await Promise.all([
        this.prisma.user.count({ where: customers }),
        this.prisma.user.count({
          where: { ...customers, kycStatus: 'APPROVED' },
        }),
        this.prisma.user.count({ where: { ...customers, ...ELIGIBLE } }),
        this.prisma.salaryPayment.aggregate({
          where: { isTest: false },
          _sum: { amount: true },
        }),
        this.prisma.salaryPayment.aggregate({
          where: { isTest: true },
          _sum: { amount: true },
        }),
        this.prisma.salaryPayment.count(),
        this.prisma.adminPayinRun.count(),
      ]);
    return {
      totalUsers: total,
      verifiedUsers: verified,
      unverifiedUsers: total - verified,
      payinEligibleUsers: eligible,
      totalConfirmedSalary: real._sum.amount ?? 0n,
      totalTestSalary: test._sum.amount ?? 0n,
      salaryPayments: payments,
      payinRuns: runs,
    };
  }

  async listUsers(
    q: AdminUserListQueryDto,
  ): Promise<{ items: AdminUserDto[]; total: number }> {
    const and: Prisma.UserWhereInput[] = [{ role: 'USER' }];
    if (q.q) {
      and.push({
        OR: [
          { email: { contains: q.q, mode: 'insensitive' } },
          { firstName: { contains: q.q, mode: 'insensitive' } },
          { lastName: { contains: q.q, mode: 'insensitive' } },
        ],
      });
    }
    if (q.kycStatus) and.push({ kycStatus: q.kycStatus });
    if (q.payinEligible === true) and.push(ELIGIBLE);
    if (q.payinEligible === false) and.push({ NOT: ELIGIBLE });
    const where: Prisma.UserWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: { salaryAccount: { select: { status: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items: rows.map(toAdminUser), total };
  }

  async userDetail(
    adminId: string,
    userId: string,
    meta: RequestMeta,
  ): Promise<AdminUserDetailDto> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, role: 'USER' },
      include: {
        salaryAccount: true,
        kycVerification: true,
        wallets: {
          include: { ledgerAccount: { select: { balance: true } } },
          orderBy: { createdAt: 'asc' },
        },
        beneficiaries: { orderBy: { createdAt: 'asc' } },
        splitRules: {
          include: {
            wallet: { select: { name: true } },
            beneficiary: { select: { name: true } },
          },
          orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (!user) throw userNotFound();

    const recent = Object.assign(new ExecutionListQueryDto(), {
      page: 1,
      limit: 20,
    });
    const [balances, payments, executions] = await Promise.all([
      this.ledger.userBalances(userId),
      this.prisma.salaryPayment.findMany({
        where: { userId },
        include: { transaction: { select: { reference: true } } },
        orderBy: { receivedAt: 'desc' },
        take: 20,
      }),
      this.executions.list(userId, recent),
    ]);
    await this.audit.record({
      action: AuditAction.ADMIN_USER_VIEWED,
      actorId: adminId,
      actorRole: 'ADMIN',
      targetType: 'user',
      targetId: userId,
      meta,
    });

    const k = user.kycVerification;
    const sa = user.salaryAccount;
    return {
      ...toAdminUser(user),
      country: user.country,
      phoneMasked: user.phone ? maskTail(user.phone, 3) : null,
      expectedSalaryDay: user.expectedSalaryDay,
      lastLoginAt: user.lastLoginAt,
      kyc: {
        status: user.kycStatus,
        idType: k?.idType ?? null,
        idNumberMasked: k?.idNumberMasked ?? null,
        identityStatus: k?.identityStatus ?? null,
        livenessStatus: k?.livenessStatus ?? null,
        approvedAt: k?.approvedAt ?? null,
      },
      salaryAccount: sa
        ? {
            status: sa.status,
            bankName: sa.bankName,
            accountNumber: sa.accountNumber ? maskTail(sa.accountNumber) : null,
            accountName: sa.accountName,
            provisionedAt: sa.provisionedAt,
          }
        : null,
      balances: {
        salary: balances.salary,
        wallets: balances.wallets,
        inTransit: balances.payoutPending,
      },
      salaryPayments: payments.map(toPayment),
      wallets: user.wallets.map((w) => ({
        id: w.id,
        name: w.name,
        category: w.category,
        status: w.status,
        balance: w.ledgerAccount?.balance ?? 0n,
        targetAmount: w.targetAmount,
      })),
      beneficiaries: user.beneficiaries.map((b) => ({
        id: b.id,
        name: b.name,
        category: b.category,
        bankName: b.bankName,
        accountNumberMasked: b.accountNumberMasked,
        accountName: b.accountName,
        deleted: b.deletedAt !== null,
      })),
      rules: user.splitRules.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        destinationType: r.destinationType,
        destinationName: r.wallet?.name ?? r.beneficiary?.name ?? '',
        method: r.method,
        fixedAmount: r.fixedAmount,
        percentageBps: r.percentageBps,
        priority: r.priority,
        deleted: r.deletedAt !== null,
      })),
      executions: executions.items,
    };
  }

  async listSalaryTransactions(
    q: SalaryTransactionQueryDto,
  ): Promise<{ items: SalaryTransactionDto[]; total: number }> {
    if (q.from && q.to && q.from > q.to) {
      throw new AppException(
        ErrorCode.INVALID_DATE_RANGE,
        '`from` must be on or before `to`.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const where: Prisma.SalaryPaymentWhereInput = {
      ...(q.userId && { userId: q.userId }),
      ...(q.status && { status: q.status }),
      ...(q.source && { source: q.source }),
      ...(q.isTest !== undefined && { isTest: q.isTest }),
      ...((q.from || q.to) && {
        receivedAt: {
          ...(q.from && { gte: startOfLagosDate(q.from) }),
          ...(q.to && { lt: endOfLagosDate(q.to) }),
        },
      }),
      ...(q.q && {
        OR: [
          { user: { email: { contains: q.q, mode: 'insensitive' } } },
          { user: { firstName: { contains: q.q, mode: 'insensitive' } } },
          { user: { lastName: { contains: q.q, mode: 'insensitive' } } },
          { providerReference: { contains: q.q, mode: 'insensitive' } },
          {
            transaction: {
              reference: { contains: q.q, mode: 'insensitive' },
            },
          },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.salaryPayment.findMany({
        where,
        include: PAYMENT_INCLUDE,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.salaryPayment.count({ where }),
    ]);
    return { items: rows.map(toSalaryTransaction), total };
  }

  async salaryTransaction(id: string): Promise<SalaryTransactionDetailDto> {
    const p = await this.prisma.salaryPayment.findUnique({
      where: { id },
      include: { ...PAYMENT_INCLUDE, adminPayinRun: { select: { id: true } } },
    });
    if (!p) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Salary transaction not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    const auto = p.splitExecutions[0];
    return {
      ...toSalaryTransaction(p),
      providerReference: p.providerReference,
      providerMovementId: p.providerMovementId,
      fee: p.fee,
      processedAt: p.processedAt,
      splitSkipText: notSplitText(p.splitSkipReason),
      payinRunId: p.adminPayinRun?.id ?? null,
      execution: auto ? await this.executions.detail(p.userId, auto.id) : null,
    };
  }

  /** A split with its allocations, for any user (admin view). */
  async execution(executionId: string) {
    const e = await this.prisma.splitExecution.findUnique({
      where: { id: executionId },
      select: { userId: true },
    });
    if (!e) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Split not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    return this.executions.detail(e.userId, executionId);
  }
}

const PAYMENT_INCLUDE = {
  transaction: { select: { reference: true } },
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
  splitExecutions: {
    where: { trigger: 'AUTO' as const },
    select: { id: true, status: true },
  },
} satisfies Prisma.SalaryPaymentInclude;

function toAdminUser(u: UserRow): Fields<AdminUserDto> {
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    emailVerified: u.emailVerifiedAt !== null,
    kycStatus: u.kycStatus,
    verified: u.kycStatus === 'APPROVED',
    tier: u.tier,
    salaryAccountStatus: u.salaryAccount?.status ?? null,
    payin: payinEligibility({
      role: u.role,
      emailVerifiedAt: u.emailVerifiedAt,
      kycStatus: u.kycStatus,
      tier: u.tier,
      salaryAccountStatus: u.salaryAccount?.status ?? null,
    }),
    createdAt: u.createdAt,
  };
}

function toPayment(
  p: Prisma.SalaryPaymentGetPayload<{
    include: { transaction: { select: { reference: true } } };
  }>,
): Fields<AdminSalaryPaymentDto> {
  return {
    id: p.id,
    reference: p.transaction.reference,
    amount: p.amount,
    source: p.source,
    isTest: p.isTest,
    status: p.status,
    payCycle: p.payCycle,
    senderName: p.senderName,
    receivedAt: p.receivedAt,
    splitSkipReason: p.splitSkipReason,
  };
}

function toSalaryTransaction(p: PaymentRow): Fields<SalaryTransactionDto> {
  return {
    ...toPayment(p),
    user: {
      id: p.user.id,
      name: `${p.user.firstName} ${p.user.lastName}`,
      email: p.user.email,
    },
    splitStatus: p.splitExecutions[0]?.status ?? null,
  };
}

function userNotFound(): AppException {
  return new AppException(
    ErrorCode.NOT_FOUND,
    'User not found.',
    HttpStatus.NOT_FOUND,
  );
}
