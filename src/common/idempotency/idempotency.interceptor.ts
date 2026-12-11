import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { ApiHeader } from '@nestjs/swagger';
import type { Response } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import type { AuthedRequest } from '../../auth/decorators.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';
import { bigintReplacer } from '../json.js';
import { IDEMPOTENCY_KEY_PATTERN, requestHash } from './idempotency.js';

/**
 * Makes a money POST safe to repeat. The client sends `Idempotency-Key`:
 * - first call: runs the handler and stores its response;
 * - same key and same body again: returns the stored response (header
 *   `Idempotent-Replayed: true`) without running the handler;
 * - same key, different body: `422 idempotency_key_reused`;
 * - same key while the first call is still running: `409 idempotency_in_progress`.
 * If the handler fails, the key is released so the client can retry it.
 * Keys are scoped per user.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(this.handle(ctx, next));
  }

  private async handle(
    ctx: ExecutionContext,
    next: CallHandler,
  ): Promise<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const userId = req.user?.id;
    if (!userId) throw new Error('@Idempotent() routes must be authenticated');

    const key = req.get('idempotency-key');
    if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Send an Idempotency-Key header (8-255 characters: letters, digits, - _ : .), unique per operation.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const path = req.originalUrl.split('?')[0];
    const hash = requestHash(req.method, path, req.body);

    try {
      await this.prisma.idempotencyRecord.create({
        data: { userId, key, method: req.method, path, requestHash: hash },
      });
    } catch (err) {
      if (!(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ))
        throw err;
      const existing = await this.prisma.idempotencyRecord.findUniqueOrThrow({
        where: { userId_key: { userId, key } },
      });
      if (existing.requestHash !== hash) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          'This Idempotency-Key was already used for a different request.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (!existing.completedAt) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_IN_PROGRESS,
          'A request with this Idempotency-Key is still being processed. Try again shortly.',
          HttpStatus.CONFLICT,
        );
      }
      res.status(existing.responseStatus ?? HttpStatus.OK);
      res.setHeader('Idempotent-Replayed', 'true');
      return existing.responseBody;
    }

    try {
      const body = await lastValueFrom(next.handle(), { defaultValue: null });
      const status =
        (Reflect.getMetadata(HTTP_CODE_METADATA, ctx.getHandler()) as
          number | undefined) ??
        (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);
      await this.prisma.idempotencyRecord.update({
        where: { userId_key: { userId, key } },
        data: {
          responseStatus: status,
          responseBody: JSON.parse(
            JSON.stringify(body, bigintReplacer) ?? 'null',
          ) as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
      });
      return body;
    } catch (err) {
      await this.prisma.idempotencyRecord.deleteMany({
        where: { userId, key, completedAt: null },
      });
      throw err;
    }
  }
}

/** Requires an Idempotency-Key on a money-moving route and replays stored responses. */
export const Idempotent = () =>
  applyDecorators(
    UseInterceptors(IdempotencyInterceptor),
    ApiHeader({
      name: 'Idempotency-Key',
      required: true,
      description:
        'Unique per operation (8-255 chars). Repeating a request with the same key returns the original response; ' +
        'the same key with a different body is refused (`idempotency_key_reused`).',
    }),
  );
