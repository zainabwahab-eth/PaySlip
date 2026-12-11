import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { AppException } from '../errors/app.exception.js';
import { codeForStatus, ErrorCode } from '../errors/error-codes.js';

export interface ErrorEnvelope {
  success: false;
  error: { code: string; message: string; details?: unknown };
}

/**
 * Turns every thrown error into the documented error envelope:
 * `{ success: false, error: { code, message, details? } }`.
 * Unexpected errors are logged in full but answered with a generic 500 so no
 * internals (stack traces, SQL, provider payloads) leak to clients.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.toEnvelope(exception);

    if (status >= 500) {
      this.logger.error(
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    res.status(status).json(body);
  }

  toEnvelope(exception: unknown): { status: number; body: ErrorEnvelope } {
    if (exception instanceof AppException) {
      return {
        status: exception.getStatus(),
        body: {
          success: false,
          error: {
            code: exception.code,
            message: exception.message,
            ...(exception.details !== undefined && {
              details: exception.details,
            }),
          },
        },
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return {
        status,
        body: {
          success: false,
          error: {
            code: codeForStatus(status),
            message: this.messageOf(exception, status),
          },
        },
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: {
        success: false,
        error: {
          code: ErrorCode.INTERNAL_ERROR,
          message: 'Something went wrong. Please try again.',
        },
      },
    };
  }

  private messageOf(exception: HttpException, status: number): string {
    if (status >= 500) return 'Something went wrong. Please try again.';
    if (status === 404) return 'Route or resource not found.';
    if (status === 429)
      return 'Too many requests. Slow down and try again shortly.';
    const response = exception.getResponse();
    if (typeof response === 'string') return response;
    const message = (response as { message?: unknown }).message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) return message.join('; ');
    return exception.message;
  }
}
