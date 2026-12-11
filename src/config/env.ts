import { z } from 'zod';

/** Integer kobo amounts arrive as strings from the environment. */
const kobo = z.coerce.bigint().nonnegative();

/**
 * Optional now, required once the owning task lands. Empty strings count as
 * missing so `.env.example`-style blank lines don't pass as configured.
 */
const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v : undefined));

const requiredString = z.string().trim().min(1, 'is required');

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(8080),
  APP_BASE_URL: z.url().default('http://localhost:8080'),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),

  DATABASE_URL: requiredString,
  DIRECT_URL: optionalSecret,

  // Auth
  JWT_ACCESS_SECRET: z
    .string()
    .min(32, 'must be at least 32 characters (use a random secret)'),
  /** Access-token lifetime in seconds (default 15 minutes). */
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  /** 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts identity numbers at rest. */
  FIELD_ENCRYPTION_KEY: z
    .string()
    .trim()
    .refine(
      (v) => Buffer.from(v, 'base64').length === 32,
      'must be 32 bytes, base64-encoded',
    ),
  /** Shared secret Cloud Scheduler sends as X-Cron-Secret. */
  CRON_SECRET: z
    .string()
    .trim()
    .min(24, 'must be at least 24 characters (use a random secret)'),

  // Email
  RESEND_API_KEY: requiredString,
  /** Accepts "name@domain" or "Name <name@domain>"; a bare address gets the PaySplit name. */
  EMAIL_FROM: z
    .string()
    .trim()
    .min(3)
    .transform((v) => (v.includes('<') ? v : `PaySplit <${v}>`)),
  /**
   * `off` records each email as SKIPPED without calling Resend. Only for test
   * runs, to spare the email quota; refused in production.
   */
  EMAIL_DELIVERY: z.enum(['on', 'off']).default('on'),

  // KYC (Task 2)
  DOJAH_BASE_URL: z.url().default('https://sandbox.dojah.io'),
  DOJAH_APP_ID: requiredString,
  DOJAH_SECRET_KEY: requiredString,
  /** Minimum Dojah liveness probability (0-100) for a selfie to count as a live person. */
  KYC_LIVENESS_MIN_PROBABILITY: z.coerce.number().min(50).max(100).default(90),
  /** Minimum selfie-to-ID face match confidence (0-100). */
  KYC_FACE_MATCH_MIN_CONFIDENCE: z.coerce.number().min(50).max(100).default(90),
  /** Failed liveness attempts allowed before KYC is rejected. */
  KYC_MAX_LIVENESS_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),

  // Payments
  HEPAID_BASE_URL: z.url(),
  HEPAID_SECRET_KEY: requiredString,
  HEPAID_WEBHOOK_SECRET: optionalSecret,
  HEPAID_REF_PREFIX: z
    .string()
    .regex(
      /^[A-Za-z0-9._:-]{2,20}$/,
      'must be 2-20 characters of letters, digits and . _ : -',
    ),

  TRANSFER_SINGLE_LIMIT_KOBO: kobo.default(100_000_000n),
  TRANSFER_DAILY_LIMIT_KOBO: kobo.default(500_000_000n),
  TRANSFER_FEE_ESTIMATE_KOBO: kobo.default(0n),

  ADMIN_SEED_EMAIL: optionalSecret,
  ADMIN_SEED_PASSWORD: optionalSecret,
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates the raw environment. Throws one error listing every problem, so a
 * misconfigured deployment fails at startup instead of on the first request.
 * Messages name the variable but never echo its value.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema
    .refine(
      (e) => !(e.NODE_ENV === 'production' && e.EMAIL_DELIVERY === 'off'),
      {
        path: ['EMAIL_DELIVERY'],
        message: 'cannot be off in production',
      },
    )
    .safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
