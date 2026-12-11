import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  HEPAID_BASE_URL: 'https://hepaid.example/v1',
  HEPAID_SECRET_KEY: 'hp_test_sk_x',
  HEPAID_REF_PREFIX: 'zw_',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'team@mail.example.com',
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  DOJAH_APP_ID: 'app',
  DOJAH_SECRET_KEY: 'test_sk',
  CRON_SECRET: 'c'.repeat(32),
};

describe('validateEnv', () => {
  it('accepts a minimal valid environment and applies defaults', () => {
    const env = validateEnv(base);
    expect(env.PORT).toBe(8080);
    expect(env.TRANSFER_SINGLE_LIMIT_KOBO).toBe(100_000_000n);
    expect(env.TRANSFER_FEE_ESTIMATE_KOBO).toBe(0n);
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.KYC_FACE_MATCH_MIN_CONFIDENCE).toBe(90);
  });

  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() =>
      validateEnv({
        ...base,
        FIELD_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64'),
      }),
    ).toThrow(/FIELD_ENCRYPTION_KEY/);
  });

  it('parses money limits as BigInt kobo, never floats', () => {
    const env = validateEnv({
      ...base,
      TRANSFER_DAILY_LIMIT_KOBO: '500000000',
    });
    expect(typeof env.TRANSFER_DAILY_LIMIT_KOBO).toBe('bigint');
  });

  it('splits CORS origins', () => {
    const env = validateEnv({
      ...base,
      CORS_ORIGINS: 'http://a.test, http://b.test',
    });
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('treats blank optional secrets as missing', () => {
    const env = validateEnv({ ...base, HEPAID_WEBHOOK_SECRET: '' });
    expect(env.HEPAID_WEBHOOK_SECRET).toBeUndefined();
  });

  it('lists every missing required variable without echoing values', () => {
    expect(() =>
      validateEnv({ HEPAID_SECRET_KEY: 'hp_test_sk_secret' }),
    ).toThrow(/DATABASE_URL[\s\S]*HEPAID_BASE_URL[\s\S]*HEPAID_REF_PREFIX/);
    try {
      validateEnv({ HEPAID_SECRET_KEY: 'hp_test_sk_secret' });
    } catch (e) {
      expect((e as Error).message).not.toContain('hp_test_sk_secret');
    }
  });

  it('rejects a reference prefix HePaid would refuse', () => {
    expect(() =>
      validateEnv({ ...base, HEPAID_REF_PREFIX: 'bad prefix!' }),
    ).toThrow(/HEPAID_REF_PREFIX/);
  });

  it('gives a bare sender address the PaySplit display name', () => {
    expect(validateEnv(base).EMAIL_FROM).toBe(
      'PaySplit <team@mail.example.com>',
    );
    expect(
      validateEnv({ ...base, EMAIL_FROM: 'Pay <a@b.co>' }).EMAIL_FROM,
    ).toBe('Pay <a@b.co>');
  });

  it('sends email by default and refuses delivery off in production', () => {
    expect(validateEnv(base).EMAIL_DELIVERY).toBe('on');
    expect(
      validateEnv({ ...base, NODE_ENV: 'test', EMAIL_DELIVERY: 'off' })
        .EMAIL_DELIVERY,
    ).toBe('off');
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', EMAIL_DELIVERY: 'off' }),
    ).toThrow(/EMAIL_DELIVERY: cannot be off in production/);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });

  it('rejects negative money limits', () => {
    expect(() =>
      validateEnv({ ...base, TRANSFER_SINGLE_LIMIT_KOBO: '-1' }),
    ).toThrow(/TRANSFER_SINGLE_LIMIT_KOBO/);
  });
});
