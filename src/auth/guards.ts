import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { Tier, UserRole } from '../generated/prisma/enums.js';
import { TIER_ORDER } from '../kyc/kyc-rules.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AuthedRequest,
  type AuthUser,
  IS_PUBLIC_KEY,
  REQUIRED_TIER_KEY,
  ROLES_KEY,
} from './decorators.js';
import { TokensService } from './tokens.service.js';

/**
 * Global guard: every route needs a valid access token unless marked
 * @Public(). The user is re-read from the database on each request, so role
 * changes and password resets take effect immediately rather than when the
 * token expires.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.get('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized();

    let claims;
    try {
      claims = this.tokens.verifyAccess(token);
    } catch (err) {
      if ((err as Error).name === 'TokenExpiredError') {
        throw new AppException(
          ErrorCode.TOKEN_EXPIRED,
          'Your access token has expired. Use your refresh token to get a new one.',
          HttpStatus.UNAUTHORIZED,
        );
      }
      throw unauthorized();
    }

    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: {
        id: true,
        email: true,
        role: true,
        emailVerifiedAt: true,
        passwordChangedAt: true,
        tier: true,
        kycStatus: true,
      },
    });
    if (!user) throw unauthorized();
    // Tokens issued before a password reset stop working at once.
    if (
      user.passwordChangedAt &&
      claims.iat * 1000 < user.passwordChangedAt.getTime() - 1000
    ) {
      throw unauthorized();
    }
    // Tokens are only issued to verified users; this is defence in depth.
    if (!user.emailVerifiedAt) {
      throw new AppException(
        ErrorCode.EMAIL_NOT_VERIFIED,
        'Verify your email address to continue.',
        HttpStatus.FORBIDDEN,
        { nextStep: 'verify_email' },
      );
    }

    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      emailVerified: true,
      tier: user.tier,
      kycStatus: user.kycStatus,
      sessionId: claims.sid ?? null,
    };
    return true;
  }
}

/** Global guard: enforces @Roles(). Runs after JwtAuthGuard. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(
      ROLES_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (!roles?.length) return true;
    const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user || !roles.includes(user.role)) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'You do not have permission to do this.',
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}

/**
 * Global guard: enforces @RequiresTier(). Runs after JwtAuthGuard, which
 * loaded the user's current tier from the database.
 */
@Injectable()
export class TierGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Tier | undefined>(
      REQUIRED_TIER_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (!required) return true;
    const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user) return false;
    assertTier(user, required);
    return true;
  }
}

/** Throws `403 kyc_required` (with the next step) unless the user has `required`. */
export function assertTier(user: AuthUser, required: Tier): void {
  if (TIER_ORDER[user.tier] >= TIER_ORDER[required]) return;
  throw new AppException(
    ErrorCode.KYC_REQUIRED,
    'Complete identity verification to do this.',
    HttpStatus.FORBIDDEN,
    {
      currentTier: user.tier,
      requiredTier: required,
      kycStatus: user.kycStatus,
      nextStep: 'GET /api/v1/kyc/status',
    },
  );
}

function unauthorized(): AppException {
  return new AppException(
    ErrorCode.UNAUTHORIZED,
    'Sign in to continue.',
    HttpStatus.UNAUTHORIZED,
  );
}
