import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalisePhone } from '../users/phone.js';
import { toUserDto, UserDto } from '../users/user.dto.js';
import type { UpdateAdminProfileDto } from './admin.dto.js';

@Injectable()
export class AdminProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async update(
    adminId: string,
    dto: UpdateAdminProfileDto,
    meta: RequestMeta,
  ): Promise<UserDto> {
    const data: { firstName?: string; lastName?: string; phone?: string } = {};
    if (dto.firstName !== undefined) data.firstName = dto.firstName;
    if (dto.lastName !== undefined) data.lastName = dto.lastName;
    if (dto.phone !== undefined) {
      const phone = normalisePhone('NG', dto.phone);
      if (!phone) {
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          'Request validation failed.',
          HttpStatus.BAD_REQUEST,
          {
            phone: [
              'phone must be a Nigerian mobile number: 11 digits starting 07, 08 or 09, or +234 followed by 10 digits',
            ],
          },
        );
      }
      data.phone = phone;
    }

    const user = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id: adminId }, data });
      await this.audit.record(
        {
          action: AuditAction.ADMIN_PROFILE_UPDATED,
          actorId: adminId,
          actorRole: 'ADMIN',
          targetType: 'user',
          targetId: adminId,
          metadata: { fields: Object.keys(data) },
          meta,
        },
        tx,
      );
      return updated;
    });
    return toUserDto(user);
  }
}
