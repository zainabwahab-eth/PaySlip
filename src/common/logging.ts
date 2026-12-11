import type { Params } from 'nestjs-pino';
import type { Env } from '../config/env.js';

/**
 * Paths removed from every log line. Request bodies are never logged, but
 * services may log objects carrying these fields, so they are listed at the
 * top level and one and two levels deep.
 */
const SENSITIVE_FIELDS = [
  'password',
  'confirmPassword',
  'newPassword',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'code',
  'otp',
  'bvn',
  'nin',
  'idNumber',
  'accountNumber',
  'selfie_image',
  'selfieImage',
  'secret',
  'apiKey',
];

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-cron-secret"]',
  'req.headers["hepaid-signature"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_FIELDS,
  ...SENSITIVE_FIELDS.map((f) => `*.${f}`),
  ...SENSITIVE_FIELDS.map((f) => `*.*.${f}`),
];

export function loggerParams(env: Pick<Env, 'NODE_ENV'>): Params {
  const pretty = env.NODE_ENV === 'development';
  return {
    pinoHttp: {
      level: env.NODE_ENV === 'test' ? 'silent' : 'info',
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      // Cloud Logging reads `severity`; keep pino's numeric level as well.
      formatters: {
        level: (label: string, number: number) => ({
          severity: label.toUpperCase(),
          level: number,
        }),
      },
      autoLogging: {
        ignore: (req) => req.url === '/api/v1/health',
      },
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          // Query strings can carry account numbers (bank resolve); drop them.
          url: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      ...(pretty && {
        transport: { target: 'pino-pretty', options: { singleLine: true } },
      }),
    },
  };
}
