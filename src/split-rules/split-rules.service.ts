import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  Beneficiary,
  SplitRule,
  Wallet,
} from '../generated/prisma/client.js';
import { Prisma } from '../generated/prisma/client.js';
import type {
  AllocationMethod,
  SplitRuleStatus,
  Tier,
} from '../generated/prisma/enums.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AppConfigService } from '../config/app-config.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { allocatedThisMonth } from './allocated-this-month.js';
import type {
  CreateSplitRuleDto,
  SplitRuleDetailDto,
  SplitRuleDto,
  UpdateSplitRuleDto,
} from './split-rule.dto.js';
import {
  nextRuleStatus,
  ruleBlockers,
  validateAllocation,
  type RuleAction,
} from './split-rule-rules.js';

type RuleWithDestination = SplitRule & {
  wallet: Wallet | null;
  beneficiary: Beneficiary | null;
};

const STATUS_FILTER: Record<string, SplitRuleStatus | undefined> = {
  active: 'ACTIVE',
  paused: 'PAUSED',
  draft: 'DRAFT',
};

const ACTION_AUDIT = {
  activate: AuditAction.SPLIT_RULE_ACTIVATED,
  pause: AuditAction.SPLIT_RULE_PAUSED,
  resume: AuditAction.SPLIT_RULE_RESUMED,
} as const;

/**
 * Split rules: one destination, one allocation method, a priority, and a
 * lifecycle DRAFT → ACTIVE ⇄ PAUSED. One live rule per destination (a partial
 * unique index backs this up). Saving or editing a rule never moves money.
 */
@Injectable()
export class SplitRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
    private readonly executions: ExecutionsService,
  ) {}

  private readonly include = { wallet: true, beneficiary: true } as const;

  /**
   * Creates a rule as a DRAFT, or already ACTIVE when `activate` is true. The
   * caller has checked the tier; the confirmation is checked here, before
   * anything is saved, so a refused activation creates nothing.
   */
  async create(
    userId: string,
    tier: Tier,
    dto: CreateSplitRuleDto,
    meta?: RequestMeta,
  ): Promise<SplitRuleDto> {
    if (dto.activate && dto.confirm !== true) {
      throw AppException.validation({
        confirm: ['confirm must be true to activate the rule'],
      });
    }
    const fixedAmount =
      dto.fixedAmount === undefined ? null : BigInt(dto.fixedAmount);
    const percentageBps = dto.percentageBps ?? null;
    const errors = validateAllocation({
      method: dto.method,
      fixedAmount,
      percentageBps,
    });
    if (Object.keys(errors).length) throw AppException.validation(errors);

    const isWallet = dto.destinationType === 'WALLET';
    const destination = isWallet
      ? await this.prisma.wallet.findFirst({
          where: { id: dto.destinationId, userId, status: 'ACTIVE' },
        })
      : await this.prisma.beneficiary.findFirst({
          where: { id: dto.destinationId, userId, deletedAt: null },
        });
    if (!destination)
      throw AppException.notFound(isWallet ? 'Wallet' : 'Beneficiary');

    await this.assertNoRuleFor(userId, dto.destinationType, dto.destinationId);
    try {
      const rule = await this.prisma.$transaction(async (tx) => {
        const created = await tx.splitRule.create({
          data: {
            userId,
            name: dto.name,
            destinationType: dto.destinationType,
            walletId: isWallet ? dto.destinationId : null,
            beneficiaryId: isWallet ? null : dto.destinationId,
            method: dto.method,
            fixedAmount,
            percentageBps,
            priority: dto.priority,
            ...(dto.activate && {
              status: 'ACTIVE' as const,
              activatedAt: new Date(),
            }),
          },
          include: this.include,
        });
        if (dto.activate) {
          await this.audit.record(
            {
              action: ACTION_AUDIT.activate,
              actorId: userId,
              actorRole: 'USER',
              targetType: 'SplitRule',
              targetId: created.id,
              meta,
              metadata: {
                from: null,
                to: 'ACTIVE',
                createdActive: true,
                destinationType: created.destinationType,
                method: created.method,
                fixedAmount: created.fixedAmount?.toString() ?? null,
                percentageBps: created.percentageBps,
                priority: created.priority,
              },
            },
            tx,
          );
        }
        return created;
      });
      return this.toDto(rule, tier);
    } catch (err) {
      // Two creates raced past the check: the partial unique index caught it.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        await this.assertNoRuleFor(
          userId,
          dto.destinationType,
          dto.destinationId,
        );
      }
      throw err;
    }
  }

  async list(
    userId: string,
    tier: Tier,
    status: 'all' | 'active' | 'paused' | 'draft',
    skip: number,
    take: number,
    q?: string,
  ): Promise<{ items: SplitRuleDto[]; total: number }> {
    const where: Prisma.SplitRuleWhereInput = {
      userId,
      deletedAt: null,
      ...(STATUS_FILTER[status] && { status: STATUS_FILTER[status] }),
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { wallet: { name: { contains: q, mode: 'insensitive' } } },
          { beneficiary: { name: { contains: q, mode: 'insensitive' } } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.splitRule.findMany({
        where,
        include: this.include,
        // Execution order: priority, then the earlier rule first.
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.splitRule.count({ where }),
    ]);
    const allocated = await allocatedThisMonth(
      this.prisma,
      rows.map((r) => r.id),
    );
    return {
      items: rows.map((r) => this.toDto(r, tier, allocated.get(r.id))),
      total,
    };
  }

  async detail(
    userId: string,
    tier: Tier,
    id: string,
  ): Promise<SplitRuleDetailDto> {
    const rule = await this.findOwned(userId, id);
    return Object.assign(await this.one(rule, tier), {
      history: await this.executions.ruleHistory(rule.id),
    });
  }

  async update(
    userId: string,
    tier: Tier,
    id: string,
    dto: UpdateSplitRuleDto,
  ): Promise<SplitRuleDto> {
    const rule = await this.findOwned(userId, id);
    const method: AllocationMethod = dto.method ?? rule.method;
    const keep = method === rule.method;
    const fixedAmount =
      method === 'FIXED'
        ? dto.fixedAmount !== undefined
          ? BigInt(dto.fixedAmount)
          : keep
            ? rule.fixedAmount
            : null
        : null;
    const percentageBps =
      method === 'PERCENTAGE'
        ? (dto.percentageBps ?? (keep ? rule.percentageBps : null))
        : null;
    // A value for the other method is a mistake, not something to drop silently.
    const errors = validateAllocation({
      method,
      fixedAmount:
        method === 'FIXED'
          ? fixedAmount
          : dto.fixedAmount === undefined
            ? null
            : BigInt(dto.fixedAmount),
      percentageBps:
        method === 'PERCENTAGE' ? percentageBps : (dto.percentageBps ?? null),
    });
    if (Object.keys(errors).length) throw AppException.validation(errors);

    const changesAllocation =
      method !== rule.method ||
      fixedAmount !== rule.fixedAmount ||
      percentageBps !== rule.percentageBps ||
      (dto.priority !== undefined && dto.priority !== rule.priority);
    if (rule.status === 'ACTIVE' && changesAllocation && dto.confirm !== true) {
      throw new AppException(
        ErrorCode.CONFIRMATION_REQUIRED,
        'This rule is active, so the change applies to your next salary. Send confirm: true to save it.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    // Conditional on the version we read, so a concurrent edit is not overwritten blindly.
    const res = await this.prisma.splitRule.updateMany({
      where: { id, userId, deletedAt: null, updatedAt: rule.updatedAt },
      data: {
        name: dto.name,
        method,
        fixedAmount,
        percentageBps,
        priority: dto.priority,
      },
    });
    if (res.count === 0) throw concurrentChange();
    return this.one(await this.findOwned(userId, id), tier);
  }

  /** activate (DRAFT → ACTIVE), pause (ACTIVE → PAUSED), resume (PAUSED → ACTIVE). Repeats are harmless. */
  async transition(
    userId: string,
    tier: Tier,
    id: string,
    action: RuleAction,
    meta: RequestMeta,
  ): Promise<SplitRuleDto> {
    const rule = await this.findOwned(userId, id);
    const next = nextRuleStatus(rule.status, action);
    if (next === 'same') return this.one(rule, tier);
    if (next === 'invalid') {
      throw new AppException(
        ErrorCode.RULE_STATE_INVALID,
        `A ${rule.status.toLowerCase()} rule cannot be ${action === 'activate' ? 'activated' : action === 'pause' ? 'paused' : 'resumed'}.`,
        HttpStatus.CONFLICT,
        { status: rule.status },
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.splitRule.updateMany({
        where: { id, userId, deletedAt: null, status: rule.status },
        data: {
          status: next,
          ...(next === 'ACTIVE' && { activatedAt: now, pausedAt: null }),
          ...(next === 'PAUSED' && { pausedAt: now }),
        },
      });
      if (res.count === 0) throw concurrentChange();
      await this.audit.record(
        {
          action: ACTION_AUDIT[action],
          actorId: userId,
          actorRole: 'USER',
          targetType: 'SplitRule',
          targetId: id,
          meta,
          metadata: {
            from: rule.status,
            to: next,
            destinationType: rule.destinationType,
            method: rule.method,
            fixedAmount: rule.fixedAmount?.toString() ?? null,
            percentageBps: rule.percentageBps,
            priority: rule.priority,
          },
        },
        tx,
      );
    });
    return this.one(await this.findOwned(userId, id), tier);
  }

  /** Soft delete: the rule stops running; past executions keep their snapshot of it. */
  async remove(userId: string, id: string, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rule = await tx.splitRule.findFirst({
        where: { id, userId, deletedAt: null },
      });
      if (!rule) throw AppException.notFound('Split rule');
      const res = await tx.splitRule.updateMany({
        where: { id, userId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (res.count === 0) throw AppException.notFound('Split rule');
      await this.audit.record(
        {
          action: AuditAction.SPLIT_RULE_DELETED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'SplitRule',
          targetId: id,
          meta,
          metadata: { previousStatus: rule.status },
        },
        tx,
      );
    });
  }

  private async findOwned(
    userId: string,
    id: string,
  ): Promise<RuleWithDestination> {
    const rule = await this.prisma.splitRule.findFirst({
      where: { id, userId, deletedAt: null },
      include: this.include,
    });
    if (!rule) throw AppException.notFound('Split rule');
    return rule;
  }

  /** `409 rule_exists_for_destination` with the existing rule's id, so the client can open it. */
  private async assertNoRuleFor(
    userId: string,
    type: 'WALLET' | 'BENEFICIARY',
    destinationId: string,
  ): Promise<void> {
    const existing = await this.prisma.splitRule.findFirst({
      where: {
        userId,
        deletedAt: null,
        ...(type === 'WALLET'
          ? { walletId: destinationId }
          : { beneficiaryId: destinationId }),
      },
      select: { id: true },
    });
    if (existing) {
      throw new AppException(
        ErrorCode.RULE_EXISTS_FOR_DESTINATION,
        'This destination already has a split rule. Edit that rule instead.',
        HttpStatus.CONFLICT,
        { ruleId: existing.id },
      );
    }
  }

  /** One rule with its allocations this month. */
  private async one(r: RuleWithDestination, tier: Tier): Promise<SplitRuleDto> {
    const allocated = await allocatedThisMonth(this.prisma, [r.id]);
    return this.toDto(r, tier, allocated.get(r.id));
  }

  toDto(
    r: RuleWithDestination,
    tier: Tier,
    allocated: bigint = 0n,
  ): SplitRuleDto {
    const w = r.wallet;
    const b = r.beneficiary;
    const removed = w ? w.status !== 'ACTIVE' : b ? b.deletedAt !== null : true;
    const blockers = ruleBlockers(
      {
        status: r.status,
        destinationType: r.destinationType,
        method: r.method,
        fixedAmount: r.fixedAmount,
        destinationRemoved: removed,
      },
      tier,
      this.config.get('TRANSFER_SINGLE_LIMIT_KOBO'),
    );
    return {
      id: r.id,
      name: r.name,
      destination: {
        type: r.destinationType,
        id: (w?.id ?? b?.id)!,
        name: (w?.name ?? b?.name)!,
        category: (w?.category ?? b?.category)!,
        bankName: b?.bankName ?? null,
        accountNumberMasked: b?.accountNumberMasked ?? null,
        removed,
      },
      method: r.method,
      fixedAmount: r.fixedAmount,
      percentageBps: r.percentageBps,
      currency: 'NGN',
      priority: r.priority,
      status: r.status,
      willRun: blockers.length === 0,
      blockers,
      allocatedThisMonth: allocated,
      activatedAt: r.activatedAt,
      pausedAt: r.pausedAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}

function concurrentChange(): AppException {
  return new AppException(
    ErrorCode.CONFLICT,
    'This rule was changed at the same time by another request. Reload it and try again.',
    HttpStatus.CONFLICT,
  );
}
