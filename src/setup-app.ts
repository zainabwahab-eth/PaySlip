import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { json, raw } from 'express';
import helmet from 'helmet';
import { bigintReplacer } from './common/json.js';
import { createValidationPipe } from './common/validation.js';
import { AppConfigService } from './config/app-config.service.js';

export const API_PREFIX = 'api/v1';

const API_DESCRIPTION = `
The PaySplit API: automatic salary splitting into Wallets and Beneficiaries.

## Conventions
- **Base path:** \`/api/v1\`. JSON only.
- **Amounts:** always **integers in kobo** (₦1 = 100 kobo) with \`currency: "NGN"\`.
  \`60000000\` means ₦600,000.00. There are no decimals anywhere in the API.
- **Percentages:** basis points (10% = \`1000\`). Percentage allocations round **down**.
- **Dates:** ISO 8601, UTC.
- **Success envelope:** \`{ "success": true, "data": …, "meta"?: { "page", "limit", "total" } }\`.
- **Error envelope:** \`{ "success": false, "error": { "code", "message", "details"? } }\`.
  Branch on \`error.code\`; it is stable.
- **Pagination:** \`?page=1&limit=20\` (max 100).
- **Idempotency:** money-moving POSTs require an \`Idempotency-Key\` header.
- **Auth:** send \`Authorization: Bearer <accessToken>\`.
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
