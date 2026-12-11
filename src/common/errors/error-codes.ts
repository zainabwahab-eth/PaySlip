/**
 * Stable, documented error codes. Clients branch on `error.code`; messages are
 * for people and may change. Add new codes here so they stay discoverable.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'validation_failed',
  BAD_REQUEST: 'bad_request',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  CONFLICT: 'conflict',
  PAYLOAD_TOO_LARGE: 'payload_too_large',
  UNSUPPORTED_MEDIA_TYPE: 'unsupported_media_type',
  RATE_LIMITED: 'rate_limited',
  INTERNAL_ERROR: 'internal_error',
  SERVICE_UNAVAILABLE: 'service_unavailable',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  // Auth
  INVALID_CREDENTIALS: 'invalid_credentials',
  EMAIL_NOT_VERIFIED: 'email_not_verified',
  INVALID_CODE: 'invalid_code',
  INVALID_REFRESH_TOKEN: 'invalid_refresh_token',
  REFRESH_TOKEN_REUSED: 'refresh_token_reused',
  TOKEN_EXPIRED: 'token_expired',
  // Reserved for later tasks (listed so the catalogue is complete in one place)
  KYC_REQUIRED: 'kyc_required',
  COUNTRY_NOT_SUPPORTED: 'country_not_supported',
  INSUFFICIENT_FUNDS: 'insufficient_funds',
  RULE_EXISTS_FOR_DESTINATION: 'rule_exists_for_destination',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency_key_required',
  IDEMPOTENCY_KEY_REUSED: 'idempotency_key_reused',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Default code for an HTTP status when a handler throws a plain Nest exception. */
export function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return ErrorCode.BAD_REQUEST;
    case 401:
      return ErrorCode.UNAUTHORIZED;
    case 403:
      return ErrorCode.FORBIDDEN;
    case 404:
      return ErrorCode.NOT_FOUND;
    case 405:
      return ErrorCode.METHOD_NOT_ALLOWED;
    case 409:
      return ErrorCode.CONFLICT;
    case 413:
      return ErrorCode.PAYLOAD_TOO_LARGE;
    case 415:
      return ErrorCode.UNSUPPORTED_MEDIA_TYPE;
    case 429:
      return ErrorCode.RATE_LIMITED;
    case 503:
      return ErrorCode.SERVICE_UNAVAILABLE;
    default:
      return status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST;
  }
}
