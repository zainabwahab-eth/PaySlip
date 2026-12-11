import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import {
  AuthService,
  CODE_SENT_MESSAGE,
  RESET_REQUESTED_MESSAGE,
  SIGNUP_ACCEPTED_MESSAGE,
} from './auth.service.js';
import { Public } from './decorators.js';
import {
  EmailOnlyDto,
  MessageDto,
  RefreshDto,
  ResetPasswordDto,
  SessionTokensDto,
  SigninDto,
  SignupDto,
  VerifyEmailDto,
} from './dto.js';
import { PASSWORD_RULES } from './password.js';
import { TokensService } from './tokens.service.js';
import type { SessionTokens } from './tokens.service.js';

/** Strict limits for unauthenticated auth endpoints (per client IP). */
const STRICT = { default: { limit: 5, ttl: 60_000 } };
const MODERATE = { default: { limit: 20, ttl: 60_000 } };

@ApiTags('Auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
  ) {}

  @Post('signup')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Create an account',
    description:
      `Creates a customer account and emails a 6-digit verification code. Password rules: ${PASSWORD_RULES}\n\n` +
      'To prevent account discovery, the response is the same whether or not the email is already registered ' +
      '(an existing owner is emailed instead). Next step: `POST /auth/verify-email`. Limited to 5 requests per minute.',
  })
  @ApiOkEnvelope(MessageDto, {
    status: 202,
    description: 'Accepted; check the inbox for a code.',
  })
  @ApiErrorResponses(400, 429)
  async signup(
    @Body() dto: SignupDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<MessageDto> {
    await this.auth.signup(dto, meta);
    return { message: SIGNUP_ACCEPTED_MESSAGE, nextStep: 'verify_email' };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Verify email with the 6-digit code',
    description:
      'Verifies the email and signs the user in. Wrong, expired or used codes answer `invalid_code` with ' +
      '`details.remainingAttempts`; after 5 wrong attempts the code stops working and a new one must be requested.',
  })
  @ApiOkEnvelope(SessionTokensDto)
  @ApiErrorResponses(400, 429)
  verifyEmail(
    @Body() dto: VerifyEmailDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SessionTokens> {
    return this.auth.verifyEmail(dto.email, dto.code, meta);
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Send a new verification code',
    description:
      'Emails a new code (older codes stop working). At most one code per minute per account; the response is ' +
      'always the same, so it does not reveal whether the account exists or is already verified.',
  })
  @ApiOkEnvelope(MessageDto, { status: 202 })
  @ApiErrorResponses(400, 429)
  async resendVerification(@Body() dto: EmailOnlyDto): Promise<MessageDto> {
    await this.auth.resendVerification(dto.email);
    return { message: CODE_SENT_MESSAGE, nextStep: 'verify_email' };
  }

  @Post('signin')
  @HttpCode(HttpStatus.OK)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Sign in (customers)',
    description:
      'Returns an access token (15 minutes) and a refresh token (7 days). A wrong email or password always ' +
      'answers `invalid_credentials`. A correct password on an unverified account answers `email_not_verified`. ' +
      'Admins use `POST /admin/auth/signin`.',
  })
  @ApiOkEnvelope(SessionTokensDto)
  @ApiErrorResponses(400, 401, 403, 429)
  signin(
    @Body() dto: SigninDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SessionTokens> {
    return this.auth.signin(dto.email, dto.password, 'USER', meta);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(MODERATE)
  @ApiOperation({
    summary: 'Get a new token pair',
    description:
      'Exchanges a refresh token for a new access token and a new refresh token. Each refresh token works once. ' +
      'Presenting one that was already used answers `refresh_token_reused` and ends every session from that ' +
      'sign-in (someone may have copied it). Works for customers and admins.',
  })
  @ApiOkEnvelope(SessionTokensDto)
  @ApiErrorResponses(400, 401, 429)
  refresh(
    @Body() dto: RefreshDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SessionTokens> {
    return this.tokens.rotate(dto.refreshToken, meta);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Throttle(MODERATE)
  @ApiOperation({
    summary: 'Sign out',
    description:
      'Ends the session the refresh token belongs to (every token from that sign-in). Always succeeds, so it ' +
      'is safe to call twice. The current access token expires on its own within 15 minutes.',
  })
  @ApiOkEnvelope(MessageDto)
  @ApiErrorResponses(400, 429)
  async logout(
    @Body() dto: RefreshDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<MessageDto> {
    await this.auth.logout(dto.refreshToken, meta);
    return { message: 'Signed out.', nextStep: 'signin' };
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Request a password reset code',
    description:
      'Emails a 6-digit reset code if the account exists. The response is always the same. Works for ' +
      'customers and admins. Next step: `POST /auth/reset-password`.',
  })
  @ApiOkEnvelope(MessageDto, { status: 202 })
  @ApiErrorResponses(400, 429)
  async forgotPassword(
    @Body() dto: EmailOnlyDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<MessageDto> {
    await this.auth.forgotPassword(dto.email, meta);
    return { message: RESET_REQUESTED_MESSAGE, nextStep: 'reset_password' };
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle(STRICT)
  @ApiOperation({
    summary: 'Set a new password with the reset code',
    description:
      `Sets a new password (${PASSWORD_RULES}) and signs out every device. A confirmation email is sent. ` +
      'Wrong or expired codes answer `invalid_code`.',
  })
  @ApiOkEnvelope(MessageDto)
  @ApiErrorResponses(400, 429)
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<MessageDto> {
    await this.auth.resetPassword(dto.email, dto.code, dto.newPassword, meta);
    return {
      message: 'Your password has been changed. Sign in with the new password.',
      nextStep: 'signin',
    };
  }
}
