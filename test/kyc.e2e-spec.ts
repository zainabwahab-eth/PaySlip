import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp } from '../src/setup-app.js';

/**
 * KYC and salary account against the real Dojah sandbox, the real HePaid
 * sandbox (one wallet is created per run, with our prefixed reference), the
 * real database and real Resend. Nothing in the app is mocked. Users are
 * created directly as verified so the run sends only the KYC email.
 */

const RUN = randomBytes(4).toString('hex');
const PASSWORD = 'Str0ngPass';
const SANDBOX_NIN = '70123456789';
const email = (label: string) => `delivered+e2e-${RUN}-${label}@resend.dev`;

/** A JPEG-shaped selfie. The Dojah sandbox does not look at image content. */
const SELFIE = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  randomBytes(4_000),
]).toString('base64');

let ipCounter = 1;
const nextIp = () => `10.20.${(ipCounter >> 8) & 255}.${ipCounter++ & 255}`;

describe('KYC and salary account (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let token = '';

  const call = (
    method: 'get' | 'post' | 'patch',
    path: string,
    body?: object,
  ) => {
    const r = request(app.getHttpServer())
      [method](`/api/v1${path}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`);
    return body ? r.send(body) : r;
  };

  async function createVerifiedUser(label: string) {
    return prisma.user.create({
      data: {
        firstName: 'Kemi',
        lastName: 'Adeyemi',
        email: email(label),
        passwordHash: await hashPassword(PASSWORD),
        emailVerifiedAt: new Date(),
      },
    });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    await createVerifiedUser('kyc');
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', nextIp())
      .send({ email: email('kyc'), password: PASSWORD });
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    token = res.body.data.accessToken;
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { contains: `e2e-${RUN}-` } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    const accounts = await prisma.salaryAccount.findMany({
      where: { userId: { in: ids } },
      select: { id: true },
    });
    // Salary account audit entries are written by the system, keyed by the account id.
    await prisma.auditLog.deleteMany({
      where: { targetId: { in: accounts.map((a) => a.id) } },
    });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it('a TIER_0 user is blocked from TIER_2 routes with kyc_required and the next step', async () => {
    const res = await call('get', '/salary-account').expect(403);
    expect(res.body.error).toMatchObject({
      code: 'kyc_required',
      details: { currentTier: 'TIER_0', requiredTier: 'TIER_2' },
    });
  });

  it('status starts at NOT_STARTED and asks for the profile', async () => {
    const res = await call('get', '/kyc/status').expect(200);
    expect(res.body.data).toMatchObject({
      status: 'NOT_STARTED',
      tier: 'TIER_0',
      nextStep: 'complete_profile',
      steps: { profile: 'PENDING', identity: 'PENDING', liveness: 'PENDING' },
      salaryAccount: null,
    });
  });

  it('identity needs a profile, and a Nigerian one', async () => {
    const none = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: SANDBOX_NIN,
    }).expect(422);
    expect(none.body.error.code).toBe('profile_incomplete');

    await call('patch', '/me/profile', {
      country: 'gb',
      phone: '+447911123456',
    }).expect(200);
    const gb = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: SANDBOX_NIN,
    }).expect(422);
    expect(gb.body.error.code).toBe('country_not_supported');
  });

  it('validates Nigerian phone numbers and stores E.164', async () => {
    const bad = await call('patch', '/me/profile', {
      country: 'NG',
      phone: '0603123456',
    }).expect(400);
    expect(bad.body.error.code).toBe('validation_failed');
    const ok = await call('patch', '/me/profile', {
      country: 'NG',
      phone: '0803 123 4567',
    }).expect(200);
    expect(ok.body.data).toMatchObject({
      country: 'NG',
      phone: '+2348031234567',
    });
  });

  it('sets the expected salary day and reports the next date', async () => {
    await call('patch', '/me/salary-date', { expectedSalaryDay: 32 }).expect(
      400,
    );
    const set = await call('patch', '/me/salary-date', {
      expectedSalaryDay: 31,
    }).expect(200);
    expect(set.body.data).toMatchObject({
      expectedSalaryDay: 31,
      isEstimate: true,
      timeZone: 'Africa/Lagos',
    });
    expect(set.body.data.nextExpectedSalaryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const got = await call('get', '/me/next-salary-date').expect(200);
    expect(got.body.data).toEqual(set.body.data);
  });

  it('saves the salary income source (employer, monthly salary, payday)', async () => {
    const empty = await call('get', '/me/salary-income').expect(200);
    expect(empty.body.data).toMatchObject({
      employerName: null,
      monthlySalaryAmount: null,
      complete: false,
    });
    await call('patch', '/me/salary-income', {}).expect(400);
    await call('patch', '/me/salary-income', {
      monthlySalaryAmount: 12.5,
    }).expect(400); // kobo are whole numbers
    await call('patch', '/me/salary-income', {
      monthlySalaryAmount: 0,
    }).expect(400);
    const set = await call('patch', '/me/salary-income', {
      employerName: '  Talent Nation ',
      monthlySalaryAmount: 60000000,
      expectedSalaryDay: 25,
    }).expect(200);
    expect(set.body.data).toMatchObject({
      employerName: 'Talent Nation',
      monthlySalaryAmount: 60000000,
      expectedSalaryDay: 25,
      complete: true,
      isEstimate: true,
    });
    // A partial update keeps the other fields.
    const partial = await call('patch', '/me/salary-income', {
      expectedSalaryDay: 28,
    }).expect(200);
    expect(partial.body.data).toMatchObject({
      employerName: 'Talent Nation',
      monthlySalaryAmount: 60000000,
      expectedSalaryDay: 28,
    });
    const me = await call('get', '/me').expect(200);
    expect(me.body.data).toMatchObject({
      employerName: 'Talent Nation',
      monthlySalaryAmount: 60000000,
      expectedSalaryDay: 28,
    });
  });

  it('the selfie step is not available before the ID is verified', async () => {
    const res = await call('post', '/kyc/liveness', {
      selfieImage: SELFIE,
    }).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'kyc_step_not_available',
      details: { nextStep: 'submit_identity' },
    });
  });

  it('an unknown NIN is not found by Dojah and asks for the ID again', async () => {
    const res = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: '12345678901',
    }).expect(422);
    expect(res.body.error.code).toBe('identity_not_found');
    const status = await call('get', '/kyc/status').expect(200);
    expect(status.body.data).toMatchObject({
      status: 'ACTION_REQUIRED',
      tier: 'TIER_0',
      nextStep: 'submit_identity',
      failureReason: 'identity_not_found',
    });
  });

  it('an ID number already approved on another account is refused before any provider call', async () => {
    const other = await createVerifiedUser('other');
    const crypto = app.get(FieldEncryptionService);
    await prisma.kycVerification.create({
      data: {
        userId: other.id,
        idType: 'NIN',
        idNumberEncrypted: crypto.encrypt('11111111111'),
        idNumberMasked: '*******1111',
        idNumberHash: crypto.blindIndex('NIN', '11111111111'),
        status: 'APPROVED',
        identityStatus: 'PASSED',
        livenessStatus: 'PASSED',
      },
    });
    const res = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: '11111111111',
    }).expect(409);
    expect(res.body.error.code).toBe('identity_in_use');
  });

  it('the sandbox NIN passes the identity step: TIER_1, masked and encrypted', async () => {
    const res = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: SANDBOX_NIN,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      status: 'IN_PROGRESS',
      tier: 'TIER_1',
      idType: 'NIN',
      idNumberMasked: '*******6789',
      nextStep: 'submit_liveness',
      steps: { profile: 'PASSED', identity: 'PASSED', liveness: 'PENDING' },
    });
    expect(JSON.stringify(res.body)).not.toContain(SANDBOX_NIN);

    const row = await prisma.kycVerification.findFirstOrThrow({
      where: { user: { email: email('kyc') } },
    });
    expect(row.idNumberEncrypted).not.toContain(SANDBOX_NIN);
    expect(app.get(FieldEncryptionService).decrypt(row.idNumberEncrypted)).toBe(
      SANDBOX_NIN,
    );

    // Completed steps are not repeated.
    const again = await call('post', '/kyc/identity', {
      idType: 'NIN',
      idNumber: SANDBOX_NIN,
    }).expect(409);
    expect(again.body.error.code).toBe('kyc_step_not_available');
    // TIER_1 is still not enough for the salary account.
    await call('get', '/salary-account').expect(403);
  });

  it('rejects an image that is not a JPEG/PNG without using an attempt', async () => {
    const res = await call('post', '/kyc/liveness', {
      selfieImage: Buffer.alloc(5_000, 7).toString('base64'),
    }).expect(422);
    expect(res.body.error).toMatchObject({
      code: 'invalid_image',
      details: { reason: 'unsupported_format' },
    });
    const status = await call('get', '/kyc/status').expect(200);
    expect(status.body.data.livenessAttemptsRemaining).toBe(5);
  });

  it('a passing selfie approves KYC, reaches TIER_2 and provisions a real HePaid salary account', async () => {
    const res = await call('post', '/kyc/liveness', {
      selfieImage: SELFIE,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      status: 'APPROVED',
      tier: 'TIER_2',
      nextStep: 'none',
      livenessAttemptsRemaining: 5,
      steps: { liveness: 'PASSED' },
    });
    const account = res.body.data.salaryAccount;
    expect(account).toMatchObject({
      status: 'ACTIVE',
      provider: 'HEPAID',
      nextStep: 'none',
    });
    expect(account.accountNumber).toMatch(/^\d{10}$/);
    expect(account.accounts.length).toBeGreaterThan(0);

    const stored = await prisma.salaryAccount.findFirstOrThrow({
      where: { user: { email: email('kyc') } },
    });
    expect(
      stored.providerReference.startsWith(
        process.env.HEPAID_REF_PREFIX ?? 'zw_',
      ),
    ).toBe(true);
    expect(stored.providerWalletId).toBeTruthy();

    const me = await call('get', '/me').expect(200);
    expect(me.body.data).toMatchObject({
      kycStatus: 'APPROVED',
      tier: 'TIER_2',
    });

    const mail = await prisma.notification.findFirst({
      where: { user: { email: email('kyc') }, type: 'KYC_APPROVED' },
    });
    expect(mail?.status).toBe('SKIPPED');
  });

  it('GET /salary-account shows the account to a TIER_2 user; retry is refused when active', async () => {
    const res = await call('get', '/salary-account').expect(200);
    expect(res.body.data).toMatchObject({ status: 'ACTIVE' });
    expect(res.body.data.bankName).toBeTruthy();
    const retry = await call('post', '/salary-account/retry').expect(409);
    expect(retry.body.error.code).toBe('salary_account_not_retryable');
  });

  it('an approved user cannot submit KYC again or change country', async () => {
    const res = await call('post', '/kyc/identity', {
      idType: 'BVN',
      idNumber: '22222222222',
    }).expect(409);
    expect(res.body.error.code).toBe('kyc_already_approved');
    await call('patch', '/me/profile', {
      country: 'GB',
      phone: '+447911123456',
    }).expect(409);
  });
});
