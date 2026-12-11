import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SalaryAccountService } from '../src/salary-account/salary-account.service.js';
import { setupApp } from '../src/setup-app.js';
import { deleteTestUsers } from './helpers.js';

/**
 * The admin area against real data: an admin sends a test salary to a verified
 * customer through the HePaid sandbox (organisation balance → the customer's
 * real wallet), the real poller confirms it and the customer's rules split it.
 */
const RUN = randomBytes(4).toString('hex');
const TAG = `e2e-${RUN}-`;
const email = (label: string) => `delivered+${TAG}${label}@resend.dev`;
const SALARY = 150_000 + Math.floor(Math.random() * 900); // ₦1,500.xx
const SECOND = 20_000 + Math.floor(Math.random() * 900);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Admin: customers, salary transactions and test pay-ins (e2e, live sandbox)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let ip = 0;
  const ada = { id: '', token: '' }; // verified, active salary account
  const bayo = { id: '', token: '' }; // not verified
  const admin = { id: '', token: '' };
  let rentId = '';
  let payinId = '';
  let firstKey = '';

  const server = () => app.getHttpServer();
  const nextIp = () => `10.57.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
  const as = (who: { token: string }) => ({
    get: (url: string) =>
      request(server())
        .get(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp()),
    patch: (url: string, body: object) =>
      request(server())
        .patch(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp())
        .send(body),
    post: (url: string, body: object = {}, key?: string) => {
      const req = request(server())
        .post(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp());
      if (key) req.set('Idempotency-Key', key);
      return req.send(body);
    },
  });
  const tick = () =>
    request(server())
      .post('/api/v1/internal/cron/tick')
      .set('X-Cron-Secret', process.env.CRON_SECRET!)
      .expect(200);

  async function waitFor<T>(
    fn: () => Promise<T | null | undefined | false>,
    ms = 60_000,
    every = 1_000,
  ): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('Timed out waiting');
      await sleep(every);
    }
  }

  async function makeUser(
    label: string,
    opts: { role?: 'ADMIN'; verified?: boolean },
  ) {
    const crypto = app.get(FieldEncryptionService);
    const nin = `7${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
    const user = await prisma.user.create({
      data: {
        firstName: label[0].toUpperCase() + label.slice(1),
        lastName: 'Test',
        email: email(label),
        passwordHash: await hashPassword('Str0ngPass'),
        emailVerifiedAt: new Date(),
        country: 'NG',
        role: opts.role ?? 'USER',
        tier: opts.verified ? 'TIER_2' : 'TIER_0',
        expectedSalaryDay: 25,
        ...(opts.verified && {
          kycStatus: 'APPROVED',
          kycVerification: {
            create: {
              idType: 'NIN',
              idNumberEncrypted: crypto.encrypt(nin),
              idNumberMasked: `*******${nin.slice(-4)}`,
              idNumberHash: crypto.blindIndex('NIN', nin),
              status: 'APPROVED',
              identityStatus: 'PASSED',
              livenessStatus: 'PASSED',
              approvedAt: new Date(),
            },
          },
        }),
      },
    });
    return user.id;
  }

  async function signIn(label: string, path = '/auth/signin') {
    const res = await request(server())
      .post(`/api/v1${path}`)
      .set('X-Forwarded-For', nextIp())
      .send({ email: email(label), password: 'Str0ngPass' });
    expect(res.status).toBe(200);
    return res.body.data.accessToken as string;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    ada.id = await makeUser('ada', { verified: true });
    bayo.id = await makeUser('bayo', {});
    admin.id = await makeUser('admin', { role: 'ADMIN' });
    const salaryAccounts = app.get(SalaryAccountService);
    await prisma.$transaction((tx) => salaryAccounts.createPending(ada.id, tx));
    const account = await salaryAccounts.provision(ada.id);
    expect(account.status).toBe('ACTIVE');
  }, 90_000);

  beforeEach(async () => {
    ada.token = await signIn('ada');
    admin.token = await signIn('admin', '/admin/auth/signin');
  });

  afterAll(async () => {
    await deleteTestUsers(prisma, TAG);
    await app.close();
  });

  it('customers cannot use admin routes; admins cannot use the customer sign-in', async () => {
    for (const url of [
      '/admin/overview',
      '/admin/users',
      '/admin/salary-transactions',
      '/admin/payins',
    ]) {
      const res = await as(ada).get(url);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('forbidden');
    }
    const post = await as(ada).post(
      '/admin/payins',
      { userId: ada.id, amount: SALARY },
      randomUUID(),
    );
    expect(post.status).toBe(403);
    const unauth = await request(server())
      .get('/api/v1/admin/overview')
      .set('X-Forwarded-For', nextIp());
    expect(unauth.status).toBe(401);
  }, 60_000);

  it('lists customers with their pay-in eligibility and refuses an ineligible pay-in with a reason', async () => {
    const list = await as(admin).get(`/admin/users?q=${TAG}`);
    expect(list.status).toBe(200);
    const rows = list.body.data as {
      id: string;
      payin: { eligible: boolean; reason: string | null };
    }[];
    expect(rows.map((r) => r.id).sort()).toEqual([ada.id, bayo.id].sort()); // no admins
    expect(rows.find((r) => r.id === ada.id)!.payin.eligible).toBe(true);
    expect(rows.find((r) => r.id === bayo.id)!.payin).toMatchObject({
      eligible: false,
      reason: 'identity_not_verified',
    });

    const eligibleOnly = await as(admin).get(
      `/admin/users?q=${TAG}&payinEligible=true`,
    );
    expect(eligibleOnly.body.data.map((r: { id: string }) => r.id)).toEqual([
      ada.id,
    ]);

    const preview = await as(admin).get(
      `/admin/payins/preview?userId=${bayo.id}&amount=${SALARY}`,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data.eligibility.eligible).toBe(false);

    const refused = await as(admin).post(
      '/admin/payins',
      { userId: bayo.id, amount: SALARY },
      randomUUID(),
    );
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('payin_not_eligible');
    expect(refused.body.error.details.reason).toBe('identity_not_verified');
    expect(
      await prisma.adminPayinRun.count({ where: { userId: bayo.id } }),
    ).toBe(0);

    const noKey = await as(admin).post('/admin/payins', {
      userId: ada.id,
      amount: SALARY,
    });
    expect(noKey.status).toBe(400);
  }, 60_000);

  it('a real test pay-in is confirmed, recorded as test salary and split by the rules', async () => {
    const w = await as(ada).post('/wallets', {
      name: 'Rent',
      category: 'RENT',
    });
    expect(w.status).toBe(201);
    rentId = w.body.data.id;
    const rule = await as(ada).post('/split-rules', {
      name: 'Rent 10%',
      destinationType: 'WALLET',
      destinationId: rentId,
      method: 'PERCENTAGE',
      percentageBps: 1000,
      priority: 1,
    });
    expect(rule.status).toBe(201);
    const act = await as(ada).post(
      `/split-rules/${rule.body.data.id}/activate`,
      { confirm: true },
    );
    expect(act.status).toBe(200);

    const before = (await as(admin).get('/admin/overview')).body.data;

    const preview = await as(admin).get(
      `/admin/payins/preview?userId=${ada.id}&amount=${SALARY}`,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      eligibility: { eligible: true },
      amount: SALARY,
      willSplit: true,
      expectedRemaining: SALARY - Math.floor(SALARY / 10),
    });
    expect(preview.body.data.rules[0]).toMatchObject({
      destinationName: 'Rent',
      amount: Math.floor(SALARY / 10),
    });

    const key = randomUUID();
    firstKey = key;
    const created = await as(admin).post(
      '/admin/payins',
      { userId: ada.id, amount: SALARY },
      key,
    );
    expect(created.status).toBe(201);
    payinId = created.body.data.id;
    expect(created.body.data.providerReference).toMatch(
      new RegExp(`^${process.env.HEPAID_REF_PREFIX ?? 'zw_'}payin_PI`),
    );
    expect(['SUBMITTED', 'CONFIRMED']).toContain(created.body.data.status);
    expect(created.body.data.overallStatus).not.toBe('SUCCESSFUL');

    // Same key: the same pay-in, never a second credit.
    const replay = await as(admin).post(
      '/admin/payins',
      { userId: ada.id, amount: SALARY },
      key,
    );
    expect(replay.body.data.id).toBe(payinId);
    expect(
      await prisma.adminPayinRun.count({ where: { userId: ada.id } }),
    ).toBe(1);

    const done = await waitFor(async () => {
      await tick();
      const res = await as(admin).get(`/admin/payins/${payinId}`);
      return res.body.data.overallStatus === 'SUCCESSFUL' && res.body.data;
    }, 120_000);
    expect(done).toMatchObject({
      status: 'CONFIRMED',
      amountSubmitted: SALARY,
      amountConfirmed: SALARY,
      notSplitReason: null,
    });
    expect(done.split.allocations[0]).toMatchObject({
      allocatedAmount: Math.floor(SALARY / 10),
      status: 'SUCCESSFUL',
    });

    // Recorded as test salary, kept apart from customer salary.
    const payment = await prisma.salaryPayment.findFirstOrThrow({
      where: { userId: ada.id },
    });
    expect(payment).toMatchObject({ source: 'ADMIN', isTest: true });
    const after = (await as(admin).get('/admin/overview')).body.data;
    expect(after.totalTestSalary - before.totalTestSalary).toBe(SALARY);
    expect(after.totalConfirmedSalary).toBe(before.totalConfirmedSalary);
    expect(after.recentUsers.length).toBeLessThanOrEqual(5);
    expect(after.recentSalaryPayments[0]).toMatchObject({
      id: payment.id,
      user: { id: ada.id },
    });
    expect(after.verificationRatePercent).toBe(
      Math.floor((after.verifiedUsers * 100) / after.totalUsers),
    );

    const txns = await as(admin).get(
      `/admin/salary-transactions?userId=${ada.id}&source=ADMIN&isTest=true`,
    );
    expect(txns.status).toBe(200);
    expect(txns.body.data).toHaveLength(1);
    expect(txns.body.data[0]).toMatchObject({
      amount: SALARY,
      splitStatus: 'SUCCESSFUL',
      user: { id: ada.id },
    });
    const detail = await as(admin).get(
      `/admin/salary-transactions/${payment.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.data.payinRunId).toBe(payinId);
    expect(detail.body.data.execution.id).toBe(done.split.id);

    const exec = await as(admin).get(`/admin/executions/${done.split.id}`);
    expect(exec.status).toBe(200);

    // The customer detail agrees with the ledger, and the view is audited.
    const user = await as(admin).get(`/admin/users/${ada.id}`);
    expect(user.status).toBe(200);
    expect(user.body.data.balances).toMatchObject({
      salary: SALARY - Math.floor(SALARY / 10),
      wallets: Math.floor(SALARY / 10),
    });
    expect(user.body.data.summary).toMatchObject({
      activeWallets: 1,
      walletsBalance: Math.floor(SALARY / 10),
      activeRules: 1,
    });
    expect(
      await prisma.auditLog.count({
        where: {
          action: 'admin.user_viewed',
          actorId: admin.id,
          targetId: ada.id,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { action: 'admin.payin_created', actorId: admin.id },
      }),
    ).toBe(1);
  }, 300_000);

  it('a second pay-in in the same pay cycle is credited but not split, and says why', async () => {
    const preview = await as(admin).get(
      `/admin/payins/preview?userId=${ada.id}&amount=${SECOND}`,
    );
    expect(preview.body.data.willSplit).toBe(false);
    expect(preview.body.data.willNotSplitReason).toBeTruthy();

    const created = await as(admin).post(
      '/admin/payins',
      { userId: ada.id, amount: SECOND },
      randomUUID(),
    );
    expect(created.status).toBe(201);
    const done = await waitFor(async () => {
      await tick();
      const res = await as(admin).get(`/admin/payins/${created.body.data.id}`);
      return res.body.data.overallStatus === 'NOT_SPLIT' && res.body.data;
    }, 120_000);
    expect(done.split).toBeNull();
    expect(done.notSplitReason).toMatch(/already/i);

    const list = await as(admin).get(`/admin/payins?userId=${ada.id}`);
    expect(list.body.meta.total).toBe(2);
    expect(list.body.data[0].id).toBe(created.body.data.id); // newest first
  }, 300_000);

  it('idempotency records expire after 7 days; an old key still never credits twice', async () => {
    const old = await prisma.idempotencyRecord.findUniqueOrThrow({
      where: { userId_key: { userId: admin.id, key: firstKey } },
    });
    await prisma.idempotencyRecord.update({
      where: { id: old.id },
      data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) },
    });
    const recent = await prisma.idempotencyRecord.count({
      where: { userId: admin.id },
    });
    expect(recent).toBeGreaterThanOrEqual(2);

    await tick();
    expect(
      await prisma.idempotencyRecord.findUnique({ where: { id: old.id } }),
    ).toBeNull();
    expect(
      await prisma.idempotencyRecord.count({ where: { userId: admin.id } }),
    ).toBe(recent - 1);

    // The record is gone, but the pay-in run is unique per (admin, key):
    // the same pay-in comes back and nothing is sent to HePaid again.
    const again = await as(admin).post(
      '/admin/payins',
      { userId: ada.id, amount: SALARY },
      firstKey,
    );
    expect(again.status).toBe(201);
    expect(again.body.data.id).toBe(payinId);
    expect(again.headers['idempotent-replayed']).toBeUndefined();
    expect(
      await prisma.adminPayinRun.count({ where: { userId: ada.id } }),
    ).toBe(2);
  }, 120_000);

  it('reconciliation: the ledger equals the real HePaid wallet after the pay-ins', async () => {
    const res = await as(admin).get(`/admin/reconciliation?userId=${ada.id}`);
    expect(res.status).toBe(200);
    const r = res.body.data;
    expect(r.ledger).toMatchObject({
      unbalancedPostings: 0,
      cachedBalanceDrift: 0,
      clearingMatchesCustomers: true,
    });
    expect(r.accounts).toHaveLength(1);
    expect(r.accounts[0]).toMatchObject({
      userId: ada.id,
      ledgerTotal: SALARY + SECOND,
      hepaidTotal: SALARY + SECOND,
      difference: 0,
      status: 'MATCH',
    });
    expect(r.provider.hepaidTotal).toBeNull(); // one customer only
    const customer = await as(ada).get('/admin/reconciliation');
    expect(customer.status).toBe(403);
  }, 60_000);

  it('an admin updates their own profile', async () => {
    const bad = await as(admin).patch('/admin/me', { phone: '12345' });
    expect(bad.status).toBe(400);
    const res = await as(admin).patch('/admin/me', {
      firstName: 'Ops',
      phone: '08031234567',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      firstName: 'Ops',
      phone: '+2348031234567',
    });
    const customer = await as(ada).patch('/admin/me', { firstName: 'X' });
    expect(customer.status).toBe(403);
  }, 60_000);
});
