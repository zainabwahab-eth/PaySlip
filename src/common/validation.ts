import { ValidationError, ValidationPipe } from '@nestjs/common';
import { AppException } from './errors/app.exception.js';

/** Flattens nested class-validator errors into `{ "a.b": ["message"] }`. */
export function flattenValidationErrors(
  errors: ValidationError[],
  parent = '',
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const err of errors) {
    const path = parent ? `${parent}.${err.property}` : err.property;
    if (err.constraints) out[path] = Object.values(err.constraints);
    if (err.children?.length) {
      Object.assign(out, flattenValidationErrors(err.children, path));
    }
  }
  return out;
}

/**
 * Global pipe: strips unknown fields, rejects requests that send them, and
 * converts payloads into DTO instances. Errors use the `validation_failed` code.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    stopAtFirstError: false,
    exceptionFactory: (errors) =>
      AppException.validation(flattenValidationErrors(errors)),
  });
}
