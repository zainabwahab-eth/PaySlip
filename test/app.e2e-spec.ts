import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp, setupSwagger } from '../src/setup-app.js';

async function createApp(
  override?: (b: ReturnType<typeof Test.createTestingModule>) => void,
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });
  override?.(builder);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  setupApp(app);
  setupSwagger(app);
  await app.init();
  return app;
}

describe('Platform (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health reports ok with a reachable database', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ status: 'ok', database: 'up' });
    expect(typeof res.body.data.databaseLatencyMs).toBe('number');
  });

  it('sets security headers', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('answers unknown routes with the error envelope', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/does-not-exist')
      .expect(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'not_found', message: 'Route or resource not found.' },
    });
  });

  it('limits request bodies to 100 KB outside the selfie route', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/signin')
      .send({ email: 'a@b.co', password: 'x'.repeat(150_000) })
      .expect(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });

  it('serves the OpenAPI document with bearer auth declared', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.paths['/api/v1/health']).toBeDefined();
    expect(res.body.components.securitySchemes['access-token']).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });
});

describe('Platform (e2e) with the database down', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp((b) =>
      b.overrideProvider(PrismaService).useValue({
        $queryRaw: () =>
          Promise.reject(new Error('connection refused at 10.0.0.5')),
        $disconnect: () => Promise.resolve(),
      }),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health answers 503 service_unavailable without leaking internals', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(503);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'service_unavailable',
        message: 'Database is unreachable.',
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.5');
  });
});
