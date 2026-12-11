import { applyDecorators, Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { ErrorCode } from '../errors/error-codes.js';

export class ApiErrorDto {
  @ApiProperty({
    description: 'Stable machine-readable code. Branch on this.',
    enum: Object.values(ErrorCode),
    example: ErrorCode.VALIDATION_FAILED,
  })
  code!: string;

  @ApiProperty({
    description: 'Human-readable message. May be reworded; do not parse it.',
    example: 'Some fields are missing or invalid.',
  })
  message!: string;

  @ApiPropertyOptional({
    description:
      'Extra information. For `validation_failed`, a map of field name to messages.',
    example: { email: ['email must be an email'] },
  })
  details?: unknown;
}

export class ErrorEnvelopeDto {
  @ApiProperty({ example: false })
  success!: false;

  @ApiProperty({ type: ApiErrorDto })
  error!: ApiErrorDto;
}

export class PageMetaDto {
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) limit!: number;
  @ApiProperty({ example: 57 }) total!: number;
}

/** Documents a `{ success: true, data: <model> }` response. */
export function ApiOkEnvelope<T extends Type<unknown>>(
  model: T,
  options: { status?: number; description?: string; isArray?: boolean } = {},
) {
  const data = options.isArray
    ? { type: 'array', items: { $ref: getSchemaPath(model) } }
    : { $ref: getSchemaPath(model) };
  return applyDecorators(
    ApiExtraModels(model, PageMetaDto),
    ApiResponse({
      status: options.status ?? 200,
      description: options.description ?? 'Success',
      schema: {
        type: 'object',
        required: ['success', 'data'],
        properties: {
          success: { type: 'boolean', example: true },
          data,
          ...(options.isArray && {
            meta: { $ref: getSchemaPath(PageMetaDto) },
          }),
        },
      },
    }),
  );
}

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: 'Validation failed (`validation_failed`) or malformed request.',
  401: 'Missing or invalid access token (`unauthorized`).',
  403: 'Authenticated but not allowed (`forbidden`, `email_not_verified`, `kyc_required`).',
  404: 'Not found, or not yours (`not_found`).',
  409: 'Conflicts with existing state (`conflict` or a specific code).',
  413: 'Request body too large (`payload_too_large`).',
  422: 'Understood but cannot be carried out; see the specific `error.code`.',
  429: 'Rate limit exceeded (`rate_limited`).',
  503: 'A dependency is unavailable (`service_unavailable`, `provider_unavailable`).',
};

/** Documents error envelopes for the listed HTTP statuses. */
export function ApiErrorResponses(...statuses: number[]) {
  return applyDecorators(
    ApiExtraModels(ErrorEnvelopeDto),
    ...statuses.map((status) =>
      ApiResponse({
        status,
        description: ERROR_DESCRIPTIONS[status] ?? 'Error',
        type: ErrorEnvelopeDto,
      }),
    ),
  );
}
