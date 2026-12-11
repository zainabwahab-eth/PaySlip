import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  NotificationPreferencesDto,
  UpdateNotificationPreferencesDto,
} from './preferences.dto.js';

const MANDATORY = [
  'Email verification codes',
  'Password reset codes',
  'Password changed',
  'Identity verification result',
  'Sign-up attempt on your email',
];

const DEFAULTS = {
  salaryReceived: true,
  splitSummary: true,
  transferReceipt: true,
  transferFailed: true,
};

@ApiTags('Me')
@ApiBearerAuth('access-token')
@Controller('me/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    summary: 'Email preferences',
    description:
      'Which optional emails are on (all are on until you change them), and the security emails that are always sent.',
  })
  @ApiOkEnvelope(NotificationPreferencesDto)
  @ApiErrorResponses(401, 403)
  async get(
    @CurrentUser() user: AuthUser,
  ): Promise<NotificationPreferencesDto> {
    const row = await this.prisma.notificationPreference.findUnique({
      where: { userId: user.id },
    });
    return toDto(row ?? DEFAULTS);
  }

  @Patch()
  @ApiOperation({
    summary: 'Turn optional emails on or off',
    description:
      'Send only the fields to change. Security emails are not listed here because they cannot be turned off.',
  })
  @ApiOkEnvelope(NotificationPreferencesDto)
  @ApiErrorResponses(400, 401, 403)
  async update(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesDto> {
    const changes = {
      ...(dto.salaryReceived !== undefined && {
        salaryReceived: dto.salaryReceived,
      }),
      ...(dto.splitSummary !== undefined && { splitSummary: dto.splitSummary }),
      ...(dto.transferReceipt !== undefined && {
        transferReceipt: dto.transferReceipt,
      }),
      ...(dto.transferFailed !== undefined && {
        transferFailed: dto.transferFailed,
      }),
    };
    const row = await this.prisma.notificationPreference.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...DEFAULTS, ...changes },
      update: changes,
    });
    return toDto(row);
  }
}

function toDto(p: typeof DEFAULTS): NotificationPreferencesDto {
  return {
    salaryReceived: p.salaryReceived,
    splitSummary: p.splitSummary,
    transferReceipt: p.transferReceipt,
    transferFailed: p.transferFailed,
    mandatory: MANDATORY,
  };
}
