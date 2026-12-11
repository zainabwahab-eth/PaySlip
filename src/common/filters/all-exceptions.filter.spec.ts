import { HttpStatus, NotFoundException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('keeps the code, message and details of an AppException', () => {
    const { status, body } = filter.toEnvelope(
      AppException.validation({ email: ['email must be an email'] }),
    );
    expect(status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: {
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Some fields are missing or invalid.',
        details: { email: ['email must be an email'] },
      },
    });
  });

  it('maps plain Nest exceptions to a stable code', () => {
    const { status, body } = filter.toEnvelope(new NotFoundException());
    expect(status).toBe(404);
    expect(body.error.code).toBe('not_found');
  });

  it('maps throttling to rate_limited', () => {
    const { status, body } = filter.toEnvelope(new ThrottlerException());
    expect(status).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(body.error.code).toBe('rate_limited');
  });

  it('hides internals of unexpected errors', () => {
    const { status, body } = filter.toEnvelope(
      new Error('relation "User" does not exist at db.internal:5432'),
    );
    expect(status).toBe(500);
    expect(body.error.code).toBe('internal_error');
    expect(JSON.stringify(body)).not.toContain('db.internal');
  });

  it('omits details when there are none', () => {
    const { body } = filter.toEnvelope(AppException.notFound('Wallet'));
    expect(body.error).toEqual({
      code: 'not_found',
      message: 'Wallet not found.',
    });
  });
});
