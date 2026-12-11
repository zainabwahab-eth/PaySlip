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
  emailEnabled: true,
  pushEnabled: true,
  smsEnabled: false,
};

@ApiTags('Me')
@ApiBearerAuth('access-token')
@Controller('me/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    summary: 'Notification preferences',
    description:
      'The Push / SMS / Email switches and which optional emails are on (all are on until you change them), and ' +
      'the security emails that are always sent. Only email is delivered today: push and SMS are stored for ' +
      'later and listed in `deliveredChannels` once they exist. The in-app feed is always on.',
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
    summary: 'Change notification preferences',
    description:
      'Send only the fields to change. `email: false` stops every optional email; security emails are always ' +
      'sent. `push` and `sms` are saved but nothing is delivered on those channels yet.',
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
      ...(dto.email !== undefined && { emailEnabled: dto.email }),
      ...(dto.push !== undefined && { pushEnabled: dto.push }),
      ...(dto.sms !== undefined && { smsEnabled: dto.sms }),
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
    channels: { email: p.emailEnabled, push: p.pushEnabled, sms: p.smsEnabled },
    deliveredChannels: ['email'],
    mandatory: MANDATORY,
  };
}
