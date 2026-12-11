import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { Request } from 'express';
import type { KycStatus, Tier, UserRole } from '../generated/prisma/enums.js';

export const IS_PUBLIC_KEY = 'isPublic';
/** Opens a route to unauthenticated callers. Every other route needs a valid access token. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const ROLES_KEY = 'roles';
/** Restricts a route to the listed roles (checked against the database, not the token). */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

export const REQUIRED_TIER_KEY = 'requiredTier';
/**
 * Requires a minimum eligibility tier (read from the database on every
 * request, never from the client). Fails with `kyc_required` and the next step.
 */
export const RequiresTier = (tier: Tier) =>
  SetMetadata(REQUIRED_TIER_KEY, tier);

/** What guards attach to the request after authenticating it. */
export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  emailVerified: boolean;
  tier: Tier;
  kycStatus: KycStatus;
  /** The session the access token belongs to; null for tokens issued before sessions were tracked. */
  sessionId: string | null;
}

export type AuthedRequest = Request & { user?: AuthUser };

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user)
      throw new Error('CurrentUser used on a route without authentication');
    return user;
  },
);
