import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { endOfLagosDate, startOfLagosDate } from '../common/lagos-time.js';
import { maskTail } from '../common/masking.js';
import { payCycleOf } from '../common/money.js';
import { nextExpectedSalaryDate } from '../users/salary-date.js';
import { accountId } from '../users/user.dto.js';
import { allocatedThisMonth } from '../split-rules/allocated-this-month.js';
import type { RequestMeta } from '../common/request-meta.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { ExecutionListQueryDto } from '../split-engine/split.dto.js';
import {
  AdminUserListQueryDto,
  SalaryTransactionQueryDto,
} from './admin.dto.js';
import type {
  AdminOverviewDto,
  AdminSalaryPaymentDto,
  AdminUserDetailDto,
  AdminUserDto,
  SalaryTransactionDetailDto,
  SalaryTransactionDto,
  Fields,
} from './admin.dto.js';
import { notSplitText, payinEligibility } from './payin-rules.js';

const ELIGIBLE: Prisma.UserWhereInput = {
  emailVerifiedAt: { not: null },
  kycStatus: 'APPROVED',
  tier: 'TIER_2',
  salaryAccount: { status: 'ACTIVE' },
};

/** Rows in the overview's Recent Users and Recent Salary payment tables. */
const RECENT = 5;

const USER_INCLUDE = {
  salaryAccount: {
    select: {
      status: true,
      bankName: true,
      accountNumber: true,
      accountName: true,
      provisionedAt: true,
    },
  },
  kycVerification: { select: { idType: true } },
} satisfies Prisma.UserInclude;

type UserRow = Prisma.UserGetPayload<{ include: typeof USER_INCLUDE }>;

interface SalaryTotals {
  total: Map<string, bigint>;
  paidThisCycle: Set<string>;
}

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
    const [
      total,
      verified,
      eligible,
      real,
      test,
      payments,
      runs,
      pending,
      recipients,
    ] = await Promise.all([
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
      this.prisma.user.count({
        where: {
          ...customers,
          kycStatus: {
            in: ['IN_PROGRESS', 'PENDING_REVIEW', 'ACTION_REQUIRED'],
          },
        },
      }),
      this.prisma.user.count({
        where: { ...customers, salaryPayments: { some: {} } },
      }),
    ]);
    const [recentUsers, recentPayments] = await Promise.all([
      this.listUsers(
        Object.assign(new AdminUserListQueryDto(), { page: 1, limit: RECENT }),
      ),
      this.listSalaryTransactions(
        Object.assign(new SalaryTransactionQueryDto(), {
          page: 1,
          limit: RECENT,
        }),
      ),
    ]);
    return {
      totalUsers: total,
      verifiedUsers: verified,
      unverifiedUsers: total - verified,
      payinEligibleUsers: eligible,
      pendingVerificationUsers: pending,
      salaryRecipients: recipients,
      totalConfirmedSalary: real._sum.amount ?? 0n,
      totalTestSalary: test._sum.amount ?? 0n,
      salaryPayments: payments,
      payinRuns: runs,
      verificationRatePercent: total ? Math.floor((verified * 100) / total) : 0,
      recentUsers: recentUsers.items,
      recentSalaryPayments: recentPayments.items,
    };
  }

  async listUsers(
    q: AdminUserListQueryDto,
  ): Promise<{ items: AdminUserDto[]; total: number }> {
    const and: Prisma.UserWhereInput[] = [{ role: 'USER' }];
    if (q.q) {
      const ref = /^USER(\d{1,9})$/i.exec(q.q);
      and.push({
        OR: [
          ...(ref ? [{ customerNumber: Number(ref[1]) }] : []),
          { email: { contains: q.q, mode: 'insensitive' } },
          { firstName: { contains: q.q, mode: 'insensitive' } },
          { lastName: { contains: q.q, mode: 'insensitive' } },
        ],
      });
    }
    if (q.kycStatus) and.push({ kycStatus: q.kycStatus });
    if (q.verified === true) and.push({ kycStatus: 'APPROVED' });
    if (q.verified === false) and.push({ NOT: { kycStatus: 'APPROVED' } });
    if (q.payinEligible === true) and.push(ELIGIBLE);
    if (q.payinEligible === false) and.push({ NOT: ELIGIBLE });
    const where: Prisma.UserWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: USER_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.user.count({ where }),
    ]);
    const totals = await this.salaryTotals(rows.map((r) => r.id));
    return { items: rows.map((u) => toAdminUser(u, totals)), total };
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
            beneficiary: { select: { name: true, bankName: true } },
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
    const [balances, payments, executions, totals, allocated] =
      await Promise.all([
        this.ledger.userBalances(userId),
        this.prisma.salaryPayment.findMany({
          where: { userId },
          include: { transaction: { select: { reference: true } } },
          orderBy: { receivedAt: 'desc' },
          take: 20,
        }),
        this.executions.list(userId, recent),
        this.salaryTotals([userId]),
        allocatedThisMonth(
          this.prisma,
          user.splitRules.map((r) => r.id),
        ),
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
    const now = new Date();
    const nextSalary = user.expectedSalaryDay
      ? nextExpectedSalaryDate(user.expectedSalaryDay, now)
      : null;
    const liveRules = user.splitRules.filter((r) => r.deletedAt === null);
    const activeWallets = user.wallets.filter((w) => w.status === 'ACTIVE');
    const liveBeneficiaries = user.beneficiaries.filter(
      (b) => b.deletedAt === null,
    );
    const activeRuleFor = new Set(
      liveRules
        .filter((r) => r.status === 'ACTIVE' && r.beneficiaryId)
        .map((r) => r.beneficiaryId),
    );
    return {
      ...toAdminUser(user, totals),
      summary: {
        activeWallets: activeWallets.length,
        walletsBalance: activeWallets.reduce(
          (sum, w) => sum + (w.ledgerAccount?.balance ?? 0n),
          0n,
        ),
        beneficiaries: liveBeneficiaries.length,
        beneficiaryCategories: new Set(liveBeneficiaries.map((b) => b.category))
          .size,
        activeRules: liveRules.filter((r) => r.status === 'ACTIVE').length,
        expectedSalaryDay: user.expectedSalaryDay,
        nextExpectedSalaryDate: nextSalary,
      },
      phoneMasked: user.phone ? maskTail(user.phone, 3) : null,
      lastLoginAt: user.lastLoginAt,
      kyc: {
        status: user.kycStatus,
        idType: k?.idType ?? null,
        idNumberMasked: k?.idNumberMasked ?? null,
        identityStatus: k?.identityStatus ?? null,
        livenessStatus: k?.livenessStatus ?? null,
        startedAt: k?.createdAt ?? null,
        identityVerifiedAt: k?.identityVerifiedAt ?? null,
        livenessVerifiedAt: k?.livenessVerifiedAt ?? null,
        approvedAt: k?.approvedAt ?? null,
      },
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
        createdAt: w.createdAt,
      })),
      beneficiaries: user.beneficiaries.map((b) => ({
        id: b.id,
        name: b.name,
        category: b.category,
        bankName: b.bankName,
        accountNumberMasked: b.accountNumberMasked,
        accountName: b.accountName,
        deleted: b.deletedAt !== null,
        nextSplitDate:
          b.deletedAt === null && activeRuleFor.has(b.id) ? nextSalary : null,
        createdAt: b.createdAt,
      })),
      rules: user.splitRules.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        destinationType: r.destinationType,
        destinationName: r.wallet?.name ?? r.beneficiary?.name ?? '',
        destinationBankName: r.beneficiary?.bankName ?? null,
        method: r.method,
        fixedAmount: r.fixedAmount,
        percentageBps: r.percentageBps,
        priority: r.priority,
        allocatedThisMonth: allocated.get(r.id) ?? 0n,
        deleted: r.deletedAt !== null,
        createdAt: r.createdAt,
      })),
      executions: executions.items,
    };
  }

  /** Confirmed salary per customer (all time) and who was paid this pay cycle. */
  private async salaryTotals(userIds: string[]): Promise<SalaryTotals> {
    if (!userIds.length) return { total: new Map(), paidThisCycle: new Set() };
    const [sums, thisCycle] = await Promise.all([
      this.prisma.salaryPayment.groupBy({
        by: ['userId'],
        where: { userId: { in: userIds } },
        _sum: { amount: true },
      }),
      this.prisma.salaryPayment.findMany({
        where: { userId: { in: userIds }, payCycle: payCycleOf(new Date()) },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);
    return {
      total: new Map(sums.map((s) => [s.userId, s._sum.amount ?? 0n])),
      paidThisCycle: new Set(thisCycle.map((p) => p.userId)),
    };
  }

  /** 404 unless the id is a customer (admins have no money history). */
  async assertCustomer(userId: string): Promise<void> {
    const n = await this.prisma.user.count({
      where: { id: userId, role: 'USER' },
    });
    if (!n) throw userNotFound();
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

function toAdminUser(u: UserRow, totals: SalaryTotals): Fields<AdminUserDto> {
  const sa = u.salaryAccount;
  return {
    id: u.id,
    accountId: accountId(u.customerNumber),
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
    country: u.country,
    idType: u.kycVerification?.idType ?? null,
    expectedSalaryDay: u.expectedSalaryDay,
    employerName: u.employerName,
    monthlySalaryAmount: u.monthlySalaryAmount,
    salaryAccount: sa
      ? {
          status: sa.status,
          bankName: sa.bankName,
          accountNumber: sa.accountNumber ? maskTail(sa.accountNumber) : null,
          accountName: sa.accountName,
          provisionedAt: sa.provisionedAt,
        }
      : null,
    totalSalaryReceived: totals.total.get(u.id) ?? 0n,
    paidThisCycle: totals.paidThisCycle.has(u.id),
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
