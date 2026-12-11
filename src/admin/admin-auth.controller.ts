import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from '../auth/auth.service.js';
import { CurrentUser, Public, Roles } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import { SessionTokensDto, SigninDto } from '../auth/dto.js';
import type { SessionTokens } from '../auth/tokens.service.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserDto, UserDto } from '../users/user.dto.js';

@ApiTags('Admin: auth')
@Controller('admin')
export class AdminAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Post('auth/signin')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Sign in (administrators)',
    description:
      'Admin-only sign-in. Customer accounts are refused with the same `invalid_credentials` error as a wrong ' +
      'password. Admins refresh, sign out and reset their password with the shared `/auth/refresh`, ' +
      '`/auth/logout`, `/auth/forgot-password` and `/auth/reset-password` endpoints.',
  })
  @ApiOkEnvelope(SessionTokensDto)
  @ApiErrorResponses(400, 401, 429)
  signin(
    @Body() dto: SigninDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SessionTokens> {
    return this.auth.signin(dto.email, dto.password, 'ADMIN', meta);
  }

  @Get('me')
  @Roles('ADMIN')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Current administrator',
    description:
      'The signed-in administrator. Customer tokens get `403 forbidden`.',
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(401, 403)
  async me(@CurrentUser() user: AuthUser): Promise<UserDto> {
    return toUserDto(
      await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
    );
  }
}
