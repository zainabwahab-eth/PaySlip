import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AppConfigService } from '../config/app-config.service.js';
import type { UserRole } from '../generated/prisma/enums.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import {
  decideRefresh,
  formatRefreshToken,
  newRefreshSecret,
  parseRefreshToken,
} from './refresh-token.js';

export const JWT_ISSUER = 'paysplit-api';
export const JWT_AUDIENCE = 'paysplit';

export interface AccessTokenClaims {
  sub: string;
  role: UserRole;
  typ: 'access';
  /** The session (refresh-token family) the token was issued for. */
  sid?: string;
  /** Issued-at, seconds. */
  iat: number;
}

export interface SessionTokens {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  tokenType: 'Bearer';
}

export interface SessionRow {
  id: string;
  userAgent: string | null;
  ip: string | null;
  signedInAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
}

@Injectable()
export class TokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {}

  private get accessTtl(): number {
    return this.config.get('JWT_ACCESS_TTL_SECONDS');
  }

  private refreshExpiry(from = new Date()): Date {
    return new Date(
      from.getTime() + this.config.get('REFRESH_TOKEN_TTL_DAYS') * 86_400_000,
    );
  }

  private signAccess(userId: string, role: UserRole, sid: string): string {
    return this.jwt.sign(
      { sub: userId, role, typ: 'access', sid },
      {
        secret: this.config.get('JWT_ACCESS_SECRET'),
        expiresIn: this.accessTtl,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        algorithm: 'HS256',
      },
    );
  }

  verifyAccess(token: string): AccessTokenClaims {
    const claims = this.jwt.verify<AccessTokenClaims>(token, {
      secret: this.config.get('JWT_ACCESS_SECRET'),
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    if (claims.typ !== 'access') throw new Error('not an access token');
    return claims;
  }

  /** Starts a new session (a new refresh-token family). */
  async issueSession(
    user: { id: string; role: UserRole },
    meta: RequestMeta,
    tx?: Prisma.TransactionClient,
  ): Promise<SessionTokens> {
    const db = tx ?? this.prisma;
    const { secret, hash } = newRefreshSecret();
    const expiresAt = this.refreshExpiry();
    const familyId = randomUUID();
    const row = await db.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: hash,
        expiresAt,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 300),
      },
    });
    return this.bundle(user, familyId, row.id, secret, expiresAt);
  }

  /**
   * Exchanges a refresh token for a new pair. The old token is retired in the
   * same transaction, under a row lock, so two concurrent refreshes with the
   * same token cannot both succeed. Reusing a retired token revokes the family.
   */
  async rotate(presented: string, meta: RequestMeta): Promise<SessionTokens> {
    const parsed = parseRefreshToken(presented);
    if (!parsed) throw this.invalid();

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "RefreshToken" WHERE id = ${parsed.id}::uuid FOR UPDATE`;
      const stored = locked.length
        ? await tx.refreshToken.findUnique({
            where: { id: parsed.id },
            include: {
              user: { select: { id: true, role: true, emailVerifiedAt: true } },
            },
          })
        : null;

      const decision = decideRefresh(stored, parsed.secret, new Date());
      if (decision === 'invalid' || decision === 'expired') {
        return { kind: decision } as const;
      }
      if (decision === 'reused') {
        await tx.refreshToken.updateMany({
          where: { familyId: stored!.familyId, revokedAt: null },
          data: { revokedAt: new Date(), revokeReason: 'reuse_detected' },
        });
        await this.audit.record(
          {
            action: AuditAction.REFRESH_TOKEN_REUSE,
            actorId: stored!.userId,
            actorRole: stored!.user.role,
            targetType: 'RefreshTokenFamily',
            targetId: stored!.familyId,
            meta,
          },
          tx,
        );
        return { kind: 'reused' } as const;
      }

      const { secret, hash } = newRefreshSecret();
      const expiresAt = this.refreshExpiry();
      const next = await tx.refreshToken.create({
        data: {
          userId: stored!.userId,
          familyId: stored!.familyId,
          tokenHash: hash,
          expiresAt,
          ip: meta.ip,
          userAgent: meta.userAgent?.slice(0, 300),
        },
      });
      await tx.refreshToken.update({
        where: { id: stored!.id },
        data: {
          replacedById: next.id,
          revokedAt: new Date(),
          revokeReason: 'rotated',
        },
      });
      return {
        kind: 'valid',
        tokens: this.bundle(
          stored!.user,
          stored!.familyId,
          next.id,
          secret,
          expiresAt,
        ),
      } as const;
    });

    if (outcome.kind === 'valid') return outcome.tokens;
    if (outcome.kind === 'reused') {
      throw new AppException(
        ErrorCode.REFRESH_TOKEN_REUSED,
        'This refresh token was already used. For your safety every session from this sign-in has been ended. Please sign in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    throw this.invalid();
  }

  /** Ends the session the token belongs to (its whole family). Silent for unknown tokens. */
  async revokeFamilyOf(
    presented: string,
  ): Promise<{ userId: string; role: UserRole } | null> {
    const parsed = parseRefreshToken(presented);
    if (!parsed) return null;
    const stored = await this.prisma.refreshToken.findUnique({
      where: { id: parsed.id },
      include: { user: { select: { role: true } } },
    });
    if (
      !stored ||
      decideRefresh(stored, parsed.secret, new Date()) === 'invalid'
    )
      return null;
    await this.prisma.refreshToken.updateMany({
      where: { familyId: stored.familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'logout' },
    });
    return { userId: stored.userId, role: stored.user.role };
  }

  /** Ends every session of a user (password reset or change, sign out everywhere). */
  async revokeAllForUser(
    userId: string,
    reason: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const res = await (tx ?? this.prisma).refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return res.count;
  }

  /**
   * The user's signed-in devices: one per sign-in (refresh-token family) that
   * still has a live token. Newest activity first.
   */
  async listSessions(userId: string, now = new Date()): Promise<SessionRow[]> {
    const live = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (live.length === 0) return [];
    const started = await this.prisma.refreshToken.groupBy({
      by: ['familyId'],
      where: { familyId: { in: live.map((t) => t.familyId) } },
      _min: { createdAt: true },
    });
    const startedAt = new Map(
      started.map((s) => [s.familyId, s._min.createdAt]),
    );
    return live.map((t) => ({
      id: t.familyId,
      userAgent: t.userAgent,
      ip: t.ip,
      signedInAt: startedAt.get(t.familyId) ?? t.createdAt,
      lastActiveAt: t.createdAt,
      expiresAt: t.expiresAt,
    }));
  }

  /** Ends one of the user's sessions. False when it is not theirs or already ended. */
  async revokeSession(
    userId: string,
    familyId: string,
    reason: string,
  ): Promise<boolean> {
    const res = await this.prisma.refreshToken.updateMany({
      where: { userId, familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return res.count > 0;
  }

  private bundle(
    user: { id: string; role: UserRole },
    familyId: string,
    refreshId: string,
    secret: string,
    expiresAt: Date,
  ): SessionTokens {
    return {
      accessToken: this.signAccess(user.id, user.role, familyId),
      accessTokenExpiresIn: this.accessTtl,
      refreshToken: formatRefreshToken(refreshId, secret),
      refreshTokenExpiresAt: expiresAt.toISOString(),
      tokenType: 'Bearer',
    };
  }

  private invalid(): AppException {
    return new AppException(
      ErrorCode.INVALID_REFRESH_TOKEN,
      'The refresh token is invalid or has expired. Please sign in again.',
      HttpStatus.UNAUTHORIZED,
    );
  }
}
