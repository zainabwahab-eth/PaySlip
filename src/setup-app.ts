import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { json, raw } from 'express';
import helmet from 'helmet';
import { bigintReplacer } from './common/json.js';
import { createValidationPipe } from './common/validation.js';
import { AppConfigService } from './config/app-config.service.js';

export const API_PREFIX = 'api/v1';

const API_DESCRIPTION = `
PaySplit receives a customer's salary into a dedicated account and splits it automatically, by the customer's
own rules, into internal **Wallets** (savings, rent, …) and transfers to **Beneficiaries** (bank accounts).
Payments run on the HePaid sandbox and identity checks on the Dojah sandbox; nothing here is mocked.

## Conventions
- **Base path:** \`/api/v1\`. JSON only.
- **Amounts:** always **integers in kobo** (₦1 = 100 kobo) with \`currency: "NGN"\`.
  \`60000000\` means ₦600,000.00. There are no decimals anywhere in the API.
- **Percentages:** basis points (10% = \`1000\`). Percentage allocations round **down** to the kobo.
- **Dates:** ISO 8601, UTC. Pay cycles, "today" and statement days use Africa/Lagos.
- **Success envelope:** \`{ "success": true, "data": …, "meta"?: { "page", "limit", "total" } }\`.
- **Error envelope:** \`{ "success": false, "error": { "code", "message", "details"? } }\`.
  Branch on \`error.code\` (snake_case, stable); \`details\` carries field errors or the reason.
- **Pagination:** \`?page=1&limit=20\` (max 100).

## Authentication
1. \`POST /auth/signup\` → a 6-digit code is emailed → \`POST /auth/verify-email\` returns a session.
2. Send \`Authorization: Bearer <accessToken>\` (15 minutes). \`POST /auth/refresh\` swaps the refresh token
   (7 days) for a new pair; each refresh token works once, and reusing an old one signs the device family out.
3. Admins sign in at \`POST /admin/auth/signin\`; customer tokens get \`403 forbidden\` on \`/admin/*\`.

## Verification tiers
| Tier | Reached when | Allows |
|---|---|---|
| \`TIER_0\` | email verified | profile, wallets, beneficiaries, draft rules |
| \`TIER_1\` | ID number verified (Dojah) | the above; liveness still pending |
| \`TIER_2\` | ID **and** selfie liveness passed | salary account, active rules, splits, transfers |

A restricted call below the needed tier answers \`403 kyc_required\` with the next step. Transfer limits:
₦1,000,000 per transfer, ₦5,000,000 per Lagos day.

## Idempotency
Money-moving POSTs (\`/split/run\`, \`/admin/payins\`) need an \`Idempotency-Key\` header (any unique string,
e.g. a UUID). Repeating the request with the same key returns the first response (header
\`Idempotent-Replayed: true\`) and never moves money twice; the same key with a different body is
\`422 idempotency_key_reused\`. Keys are remembered for 7 days.

## From salary to split
1. A verified customer gets a **salary account** (a HePaid wallet with a bank account number).
2. Money paid into it is detected by a poller every minute (and webhooks when delivered), recorded once in
   the double-entry ledger, and the customer is emailed.
3. The customer's **active rules** run in priority order: wallet allocations settle at once; beneficiary
   transfers start \`PENDING\` and settle when the bank confirms. A rule that doesn't fit is skipped, never
   paid in part. One automatic split per pay cycle (month); **Run Now** splits what is left on demand.
4. Every movement appears in \`/transactions\`, statements and the dashboard, all read from the ledger.
   Admins can send a test salary (\`POST /admin/payins\`) and reconcile the ledger with HePaid
   (\`GET /admin/reconciliation\`).
`.trim();

/** Applies the middleware and global settings shared by the server, tests and doc export. */
export function setupApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);

  // Cloud Run puts one proxy hop in front of the container; trust only that,
  // so rate limiting keys on the real client IP without trusting spoofed headers.
  app.set('trust proxy', 1);
  app.set('json replacer', bigintReplacer);

  app.use(helmet());
  app.enableCors({
    origin: config.get('CORS_ORIGINS'),
    credentials: false,
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  });

  // Selfies are base64 images (up to 5 MB decoded, about 6.7 MB encoded), so
  // only that route accepts a large body; everything else is limited to
  // 100 KB. Nest skips its own JSON parser once one is registered, so both
  // are registered here, the specific one first.
  app.use(`/${API_PREFIX}/kyc/liveness`, json({ limit: '7mb' }));
  // Webhook signatures are computed over the exact bytes received.
  app.use(`/${API_PREFIX}/webhooks/hepaid`, raw({ type: '*/*', limit: '1mb' }));
  app.use(json({ limit: '100kb' }));

  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();
}

export function buildOpenApiDocument(
  app: NestExpressApplication,
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('PaySplit API')
    .setDescription(API_DESCRIPTION)
    .setVersion('1.0.0')
    .addTag(
      'Auth',
      'Sign up, verify email, sign in, refresh, reset password, sign out everywhere.',
    )
    .addTag(
      'Me',
      'Profile, salary income, password, signed-in devices and email preferences.',
    )
    .addTag(
      'KYC',
      'Identity (NIN or BVN) and selfie liveness through Dojah; sets the tier.',
    )
    .addTag(
      'Salary account',
      'The HePaid account salaries are paid into (TIER_2).',
    )
    .addTag('Wallets', 'Internal savings pots, held in the ledger.')
    .addTag(
      'Beneficiaries',
      'Bank accounts transfers go to (name checked with the bank).',
    )
    .addTag('Split rules', 'Fixed or percentage rules, in priority order.')
    .addTag('Split', 'Previews, Run Now and split history.')
    .addTag(
      'Transactions',
      'History, receipts and statements, from the ledger.',
    )
    .addTag('Dashboard', 'Balances, this month and the last six months.')
    .addTag('Notifications', 'The in-app notification feed.')
    .addTag(
      'Analytics',
      'Inflow, distribution, rule success and cash flow over time.',
    )
    .addTag('Admin: auth', 'Admin sign-in.')
    .addTag(
      'Admin',
      'Overview, customers, salary transactions, reconciliation.',
    )
    .addTag(
      'Admin: test pay-ins',
      'Send a test salary through the HePaid sandbox.',
    )
    .addTag('Health', 'Liveness and database check.')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      'access-token',
    )
    // No servers here: Swagger UI then calls the host it was loaded from, so
    // "Try it out" works locally and on Cloud Run. The exported file lists both.
    .build();
  return SwaggerModule.createDocument(app, config);
}

export function setupSwagger(app: NestExpressApplication): OpenAPIObject {
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs-json',
    customSiteTitle: 'PaySplit API docs',
    swaggerOptions: { persistAuthorization: true },
  });
  return document;
}
