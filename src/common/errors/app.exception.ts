import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes.js';

export interface AppErrorBody {
  code: ErrorCode;
  message: string;
  details?: unknown;
}

/**
 * The exception every service should throw for an expected failure. It
 * carries a stable `code` that the exception filter puts in the error envelope.
 */
export class AppException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    readonly details?: unknown,
  ) {
    super({ code, message, details } satisfies AppErrorBody, status);
  }

  static validation(details: Record<string, string[]>): AppException {
    return new AppException(
      ErrorCode.VALIDATION_FAILED,
      'Some fields are missing or invalid.',
      HttpStatus.BAD_REQUEST,
      details,
    );
  }

  static notFound(what = 'Resource'): AppException {
    return new AppException(
      ErrorCode.NOT_FOUND,
      `${what} not found.`,
      HttpStatus.NOT_FOUND,
    );
  }

  /** A partner we depend on could not answer; nothing was changed. */
  static providerUnavailable(
    message = 'Our payment partner is not responding. Nothing was changed; please try again shortly.',
  ): AppException {
    return new AppException(
      ErrorCode.PROVIDER_UNAVAILABLE,
      message,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
