import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { AppException } from '../common/errors/app.exception.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AuthService } from './auth.service.js';
import { CurrentUser } from './decorators.js';
import type { AuthUser } from './decorators.js';
import { deviceLabel } from './device-label.js';
import {
  ChangePasswordDto,
  DeviceSessionDto,
  LogoutAllDto,
  SessionTokensDto,
} from './dto.js';
import { PASSWORD_RULES } from './password.js';
import { TokensService } from './tokens.service.js';
import type { SessionTokens } from './tokens.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/** Password change and signed-in devices, for customers and admins. */
@ApiBearerAuth('access-token')
@Controller()
export class SessionsController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
    private readonly audit: AuditService,
  ) {}

  @Patch('me/password')
  @ApiTags('Me')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Change your password',
    description:
      `Needs the current password. New password: ${PASSWORD_RULES} Every device is signed out and a confirmation ` +
      'email is sent. The response is a new token pair for this device: replace the stored tokens with it, ' +
      'because the old ones stop working. A wrong current password answers `400 current_password_incorrect`. ' +
      'Limited to 5 requests per minute.',
  })
  @ApiOkEnvelope(SessionTokensDto)
  @ApiErrorResponses(400, 401, 403, 429)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SessionTokens> {
    return this.auth.changePassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
      meta,
    );
  }

  @Get('me/sessions')
  @ApiTags('Me')
  @ApiOperation({
    summary: 'Signed-in devices',
    description:
      'One entry per sign-in that has not ended, most recently active first. `current` marks this device.',
  })
  @ApiOkEnvelope(DeviceSessionDto, { isArray: true })
  @ApiErrorResponses(401, 403)
  async sessions(@CurrentUser() user: AuthUser): Promise<DeviceSessionDto[]> {
    const rows = await this.tokens.listSessions(user.id);
    return rows.map((s) => ({
      id: s.id,
      device: deviceLabel(s.userAgent),
      userAgent: s.userAgent,
      location: null,
      ip: s.ip,
      signedInAt: s.signedInAt,
      lastSeenAt: s.lastActiveAt,
      expiresAt: s.expiresAt,
      current: s.id === user.sessionId,
    }));
  }

  @Delete('me/sessions/:id')
  @ApiTags('Me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Sign a device out',
    description:
      'Ends that sign-in: its refresh token stops working at once and its access token expires within 15 ' +
      'minutes. Works on the current device too. Unknown or already ended sessions answer 404.',
  })
  @ApiErrorResponses(400, 401, 403, 404)
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    if (!(await this.tokens.revokeSession(user.id, id, 'device_signed_out'))) {
      throw AppException.notFound('Session');
    }
    await this.audit.recordSafely({
      action: AuditAction.SESSION_REVOKED,
      actorId: user.id,
      actorRole: user.role,
      targetType: 'RefreshTokenFamily',
      targetId: id,
      meta,
      metadata: { current: id === user.sessionId },
    });
  }

  @Post('me/sessions/revoke-all')
  @ApiTags('Me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log out all devices',
    description:
      'Ends every sign-in, this one included. Refresh tokens stop working at once; access tokens expire ' +
      'within 15 minutes. Customers and admins.',
  })
  @ApiOkEnvelope(LogoutAllDto)
  @ApiErrorResponses(401, 403)
  async logoutAll(
    @CurrentUser() user: AuthUser,
    @ReqMeta() meta: RequestMeta,
  ): Promise<LogoutAllDto> {
    const ended = await this.tokens.revokeAllForUser(user.id, 'logout_all');
    await this.audit.recordSafely({
      action: AuditAction.LOGOUT_ALL,
      actorId: user.id,
      actorRole: user.role,
      targetType: 'User',
      targetId: user.id,
      meta,
      metadata: { sessionsEnded: ended },
    });
    return {
      message: `Signed out of ${ended} ${ended === 1 ? 'device' : 'devices'}.`,
      sessionsEnded: ended,
    };
  }
}
