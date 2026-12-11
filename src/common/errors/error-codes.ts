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
  CURRENT_PASSWORD_INCORRECT: 'current_password_incorrect',
  // Profile and KYC
  KYC_REQUIRED: 'kyc_required',
  COUNTRY_NOT_SUPPORTED: 'country_not_supported',
  PROFILE_INCOMPLETE: 'profile_incomplete',
  KYC_ALREADY_APPROVED: 'kyc_already_approved',
  KYC_REJECTED: 'kyc_rejected',
  KYC_STEP_NOT_AVAILABLE: 'kyc_step_not_available',
  IDENTITY_NOT_FOUND: 'identity_not_found',
  IDENTITY_IN_USE: 'identity_in_use',
  INVALID_IMAGE: 'invalid_image',
  LIVENESS_FAILED: 'liveness_failed',
  SALARY_ACCOUNT_NOT_RETRYABLE: 'salary_account_not_retryable',
  // Webhooks and idempotency
  INVALID_SIGNATURE: 'invalid_signature',
  IDEMPOTENCY_IN_PROGRESS: 'idempotency_in_progress',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency_key_required',
  IDEMPOTENCY_KEY_REUSED: 'idempotency_key_reused',
  // Wallets, beneficiaries and split rules
  WALLET_NOT_EMPTY: 'wallet_not_empty',
  BANK_NOT_SUPPORTED: 'bank_not_supported',
  ACCOUNT_NOT_RESOLVED: 'account_not_resolved',
  BENEFICIARY_HAS_PENDING_TRANSFERS: 'beneficiary_has_pending_transfers',
  RULE_EXISTS_FOR_DESTINATION: 'rule_exists_for_destination',
  RULE_STATE_INVALID: 'rule_state_invalid',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  // Split engine
  NOTHING_TO_SPLIT: 'nothing_to_split',
  NO_ACTIVE_RULES: 'no_active_rules',
  // Transactions and statements
  RECEIPT_UNAVAILABLE: 'receipt_unavailable',
  INVALID_DATE_RANGE: 'invalid_date_range',
  // Admin
  PAYIN_NOT_ELIGIBLE: 'payin_not_eligible',
  PAYIN_REJECTED: 'payin_rejected',
  // Reserved for later tasks (listed so the catalogue is complete in one place)
  INSUFFICIENT_FUNDS: 'insufficient_funds',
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
