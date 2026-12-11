import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import type { Prisma, User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalisePhone } from './phone.js';
import type {
  NextSalaryDateDto,
  OnboardingDto,
  SalaryIncomeDto,
  UpdateSalaryIncomeDto,
} from './profile.dto.js';
import { nextExpectedSalaryDate, SALARY_TIME_ZONE } from './salary-date.js';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async updateProfile(
    userId: string,
    country: string,
    rawPhone: string,
    meta: RequestMeta,
  ): Promise<User> {
    const phone = normalisePhone(country, rawPhone);
    if (!phone) {
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Request validation failed.',
        HttpStatus.BAD_REQUEST,
        {
          phone: [
            country === 'NG'
              ? 'phone must be a Nigerian mobile number: 11 digits starting 07, 08 or 09, or +234 followed by 10 digits'
              : 'phone must be in international format, e.g. +447911123456',
          ],
        },
      );
    }

    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { kycVerification: { select: { identityStatus: true } } },
    });
    // The verified identity is tied to the country; changing it later would bypass KYC rules.
    if (
      current.country &&
      current.country !== country &&
      current.kycVerification?.identityStatus === 'PASSED'
    ) {
      throw new AppException(
        ErrorCode.CONFLICT,
        'Your country cannot change after your identity has been verified. Contact support if it is wrong.',
        HttpStatus.CONFLICT,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data: { country, phone },
      });
      await this.audit.record(
        {
          action: AuditAction.PROFILE_UPDATED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'User',
          targetId: userId,
          meta,
          metadata: {
            fields: ['country', 'phone'],
            countryChanged: current.country !== country,
          },
        },
        tx,
      );
      return user;
    });
  }

  async setSalaryDay(userId: string, day: number): Promise<NextSalaryDateDto> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { expectedSalaryDay: day },
    });
    return toNextSalaryDate(day);
  }

  async updateName(
    userId: string,
    firstName: string,
    lastName: string,
    meta: RequestMeta,
  ): Promise<User> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data: { firstName, lastName },
      });
      await this.audit.record(
        {
          action: AuditAction.PROFILE_UPDATED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'User',
          targetId: userId,
          metadata: { fields: ['firstName', 'lastName'] },
          meta,
        },
        tx,
      );
      return user;
    });
  }

  async onboarding(userId: string): Promise<OnboardingDto> {
    const [user, wallets, beneficiaries, rules] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      this.prisma.wallet.count({ where: { userId, status: 'ACTIVE' } }),
      this.prisma.beneficiary.count({ where: { userId, deletedAt: null } }),
      this.prisma.splitRule.count({ where: { userId, deletedAt: null } }),
    ]);
    return toOnboarding({
      identityVerified: user.kycStatus === 'APPROVED',
      salaryIncome: toSalaryIncome(user).complete,
      wallet: wallets > 0,
      beneficiary: beneficiaries > 0,
      rule: rules > 0,
    });
  }

  async salaryIncome(userId: string): Promise<SalaryIncomeDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    return toSalaryIncome(user);
  }

  async updateSalaryIncome(
    userId: string,
    dto: UpdateSalaryIncomeDto,
    meta: RequestMeta,
  ): Promise<SalaryIncomeDto> {
    const data: Prisma.UserUpdateInput = {};
    if (dto.employerName !== undefined) data.employerName = dto.employerName;
    if (dto.monthlySalaryAmount !== undefined)
      data.monthlySalaryAmount = BigInt(dto.monthlySalaryAmount);
    if (dto.expectedSalaryDay !== undefined)
      data.expectedSalaryDay = dto.expectedSalaryDay;
    if (!Object.keys(data).length) {
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Send at least one of employerName, monthlySalaryAmount, expectedSalaryDay.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const user = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id: userId }, data });
      await this.audit.record(
        {
          action: AuditAction.PROFILE_UPDATED,
          actorId: userId,
          actorRole: 'USER',
          targetType: 'User',
          targetId: userId,
          metadata: { fields: Object.keys(data) },
          meta,
        },
        tx,
      );
      return updated;
    });
    return toSalaryIncome(user);
  }

  async nextSalaryDate(userId: string): Promise<NextSalaryDateDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    return toNextSalaryDate(user.expectedSalaryDay);
  }
}

export function toOnboarding(s: {
  identityVerified: boolean;
  salaryIncome: boolean;
  wallet: boolean;
  beneficiary: boolean;
  rule: boolean;
}): OnboardingDto {
  const checklist = [
    {
      key: 'SALARY_INCOME',
      title: 'Salary Income Source',
      description: 'Employer, monthly salary and expected payday',
      done: s.salaryIncome,
    },
    {
      key: 'FIRST_WALLET',
      title: 'Create First Wallet',
      description: 'A savings pocket for part of your salary',
      done: s.wallet,
    },
    {
      key: 'FIRST_BENEFICIARY',
      title: 'Create First Beneficiary',
      description: 'A bank account you send money to',
      done: s.beneficiary,
    },
    {
      key: 'FIRST_RULE',
      title: 'Create Split Rule',
      description: 'Decide how your salary is split',
      done: s.rule,
    },
  ];
  const checklistDone = checklist.filter((c) => c.done).length;
  const steps = [
    {
      key: 'SIGN_UP',
      title: 'Sign up Account',
      description: 'Create your Paysplit account',
      done: true,
    },
    {
      key: 'IDENTITY_VERIFICATION',
      title: 'Profile & Identity Verification',
      description: 'Verify using a government-issued ID',
      done: s.identityVerified,
    },
    {
      key: 'SETUP_CHECKLIST',
      title: 'Setup Checklist',
      description: 'Add salary source and set your first rule.',
      done: checklistDone === checklist.length,
    },
  ];
  // Twelfths: 4 per main step, 1 per checklist item.
  const twelfths = 4 + (s.identityVerified ? 4 : 0) + checklistDone;
  const complete = steps.every((x) => x.done);
  return {
    percent: Math.floor((twelfths * 100) / 12),
    complete,
    nextStep: !s.identityVerified
      ? 'IDENTITY_VERIFICATION'
      : complete
        ? null
        : 'SETUP_CHECKLIST',
    steps,
    checklist,
  };
}

export function toSalaryIncome(user: {
  employerName: string | null;
  monthlySalaryAmount: bigint | null;
  expectedSalaryDay: number | null;
}): SalaryIncomeDto {
  return {
    ...toNextSalaryDate(user.expectedSalaryDay),
    employerName: user.employerName,
    monthlySalaryAmount: user.monthlySalaryAmount,
    complete:
      user.employerName !== null &&
      user.monthlySalaryAmount !== null &&
      user.expectedSalaryDay !== null,
  };
}

export function toNextSalaryDate(
  day: number | null,
  now = new Date(),
): { [K in keyof NextSalaryDateDto]: NextSalaryDateDto[K] } {
  const next = day ? nextExpectedSalaryDate(day, now) : null;
  return {
    expectedSalaryDay: day,
    nextExpectedSalaryDate: next,
    nextExpectedSplitDate: next,
    isEstimate: true,
    timeZone: SALARY_TIME_ZONE,
  };
}
