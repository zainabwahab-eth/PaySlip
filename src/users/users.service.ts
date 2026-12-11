import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import type { User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalisePhone } from './phone.js';
import type { NextSalaryDateDto } from './profile.dto.js';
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

  async nextSalaryDate(userId: string): Promise<NextSalaryDateDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    return toNextSalaryDate(user.expectedSalaryDay);
  }
}

export function toNextSalaryDate(
  day: number | null,
  now = new Date(),
): NextSalaryDateDto {
  const next = day ? nextExpectedSalaryDate(day, now) : null;
  return {
    expectedSalaryDay: day,
    nextExpectedSalaryDate: next,
    nextExpectedSplitDate: next,
    isEstimate: true,
    timeZone: SALARY_TIME_ZONE,
  };
}
