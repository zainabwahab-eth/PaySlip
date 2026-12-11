import { randomBytes } from 'node:crypto';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { Idempotent } from '../src/common/idempotency/idempotency.interceptor.js';
import {
  InsufficientBalanceError,
  LedgerInvariantError,
} from '../src/ledger/ledger-rules.js';
import { LedgerService } from '../src/ledger/ledger.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../src/providers/payment-provider.js';
import { signHePaidPayload } from '../src/salary-intake/webhook-signature.js';
import { SalaryAccountService } from '../src/salary-account/salary-account.service.js';
import { setupApp } from '../src/setup-app.js';
import { deleteTestUsers } from './helpers.js';

/**
 * Salary intake against the real HePaid sandbox: a real wallet, real credits
 * from the organisation balance (₦1,500 and ₦2,000), the real statement
 * endpoint, the real job runner and tick endpoint, and real emails. The only
 * thing the test plays is HePaid's webhook sender: it signs a
 * `wallet.credited` delivery for the same credit with a test secret, as HePaid
 * would (the shared sandbox has no webhook endpoint we can register).
 */

// Config is validated when AppModule is imported, so the webhook secret must
// be in the environment before the imports run.
const WEBHOOK_SECRET = vi.hoisted(() => {
  const secret = `whsec_e2e_${Math.random().toString(36).slice(2)}${Date.now()}`;
  process.env.HEPAID_WEBHOOK_SECRET = secret;
  return secret;
});
const RUN = randomBytes(4).toString('hex');
const TAG = `e2e-${RUN}-`;
const email = (label: string) => `delivered+${TAG}${label}@resend.dev`;

/** Test-only route to exercise the Idempotency-Key interceptor end to end. */
@Controller('e2e-idempotency')
class IdempotencyProbeController {
  calls = 0;
  @Post()
  @HttpCode(201)
  @Idempotent()
  probe(@Body() body: Record<string, unknown>) {
    this.calls++;
    return { calls: this.calls, echo: body, amount: 150_000n };
  }
}

describe('Ledger, jobs and salary intake (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let provider: PaymentProvider;
  let userId = '';
  let walletRef = '';
  let token = '';
  const creditRef = `${process.env.HEPAID_REF_PREFIX ?? 'zw_'}e2e_${RUN}_credit_1`;
  const webhookEventIds: string[] = [];

  const server = () => app.getHttpServer();
  const tick = () =>
    request(server())
      .post('/api/v1/internal/cron/tick')
      .set('X-Cron-Secret', process.env.CRON_SECRET!);
  const deliver = (
    payload: object,
    opts: { secret?: string; t?: number } = {},
  ) => {
    const raw = JSON.stringify(payload);
    return request(server())
      .post('/api/v1/webhooks/hepaid')
      .set('Content-Type', 'application/json')
      .set(
        'HePaid-Signature',
        signHePaidPayload(raw, opts.secret ?? WEBHOOK_SECRET, opts.t),
      )
      .send(raw);
  };
  const payments = () =>
    prisma.salaryPayment.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });

  async function waitFor<T>(
    fn: () => Promise<T | null | undefined | false>,
    ms = 15_000,
  ): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('Timed out waiting');
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [IdempotencyProbeController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    provider = app.get(PAYMENT_PROVIDER);

    // An approved user with a real HePaid salary account.
    const crypto = app.get(FieldEncryptionService);
    const user = await prisma.user.create({
      data: {
        firstName: 'Tunde',
        lastName: 'Bello',
        email: email('salary'),
        passwordHash: await hashPassword('Str0ngPass'),
        emailVerifiedAt: new Date(),
        country: 'NG',
        phone: '+2348031234567',
        kycStatus: 'APPROVED',
        tier: 'TIER_2',
        kycVerification: {
          create: {
            idType: 'NIN',
            idNumberEncrypted: crypto.encrypt('70123456789'),
            idNumberMasked: '*******6789',
            idNumberHash: crypto.blindIndex('NIN', '70123456789'),
            status: 'APPROVED',
            identityStatus: 'PASSED',
            livenessStatus: 'PASSED',
            approvedAt: new Date(),
          },
        },
      },
    });
    userId = user.id;
    const salaryAccounts = app.get(SalaryAccountService);
    await prisma.$transaction((tx) => salaryAccounts.createPending(userId, tx));
    const account = await salaryAccounts.provision(userId);
    expect(account.status).toBe('ACTIVE');
    walletRef = account.providerReference;

    const signin = await request(server())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', '10.30.0.1')
      .send({ email: email('salary'), password: 'Str0ngPass' });
    token = signin.body.data.accessToken;
  });

  afterAll(async () => {
    const events = await prisma.webhookEvent.findMany({
      where: { eventId: { in: webhookEventIds } },
    });
    await prisma.job.deleteMany({
      where: { uniqueKey: { in: events.map((e) => `webhook:${e.id}`) } },
    });
    await prisma.webhookEvent.deleteMany({
      where: { id: { in: events.map((e) => e.id) } },
    });
    await deleteTestUsers(prisma, TAG);
    await app.close();
  });

  // ---------------------------------------------------------------- tick

  it('the tick endpoint needs the cron secret and is not in the API docs', async () => {
    await request(server()).post('/api/v1/internal/cron/tick').expect(401);
    await request(server())
      .post('/api/v1/internal/cron/tick')
      .set('X-Cron-Secret', 'wrong')
      .expect(401);
    const docs = await request(server()).get('/docs-json');
    if (docs.status === 200)
      expect(Object.keys(docs.body.paths)).not.toContain(
        '/api/v1/internal/cron/tick',
      );
  });

  // ---------------------------------------------------------------- webhook + poll

  it('a real credit announced by webhook is recorded once, with a balanced posting', async () => {
    const credit = await provider.creditWallet({
      walletReference: walletRef,
      reference: creditRef,
      amount: 150_000n,
      narration: 'December salary',
    });
    expect(credit.reference).toBe(creditRef);

    const eventId = `evt_${RUN}_1`;
    webhookEventIds.push(eventId);
    const event = {
      id: eventId,
      type: 'wallet.credited',
      createdAt: new Date().toISOString(),
      mode: 'Test',
      data: {
        transaction: {
          id: `txn_${RUN}`,
          reference: creditRef,
          status: 'Succeeded',
          amount: 150_000,
          amountPaid: 150_000,
          fee: 0,
          feePaidBy: 'Organization',
          paidAt: new Date().toISOString(),
          sender: {
            accountName: 'ACME PAYROLL LTD',
            accountNumber: '0123456789',
            bankCode: '057',
          },
        },
        wallet: { reference: walletRef },
      },
    };
    const first = await deliver(event).expect(200);
    expect(first.body.data).toEqual({ received: true, duplicate: false });

    const [payment] = await waitFor(async () => {
      const p = await payments();
      return p.length ? p : null;
    });
    expect(payment).toMatchObject({
      source: 'WEBHOOK',
      amount: 150_000n,
      providerReference: creditRef,
    });
    expect(payment.senderName).toBe('ACME PAYROLL LTD');

    // The stored event keeps no sender account number.
    const stored = await prisma.webhookEvent.findFirstOrThrow({
      where: { eventId },
    });
    expect(JSON.stringify(stored.summary)).not.toContain('0123456789');

    // HePaid retries the same delivery: acknowledged, nothing new.
    const again = await deliver(event).expect(200);
    expect(again.body.data).toEqual({ received: true, duplicate: true });

    // Same credit, a different event id (e.g. a resend): still one payment.
    webhookEventIds.push(`${eventId}_resend`);
    await deliver({ ...event, id: `${eventId}_resend` }).expect(200);
    await waitFor(() =>
      prisma.webhookEvent.findFirst({
        where: { eventId: `${eventId}_resend`, processedAt: { not: null } },
      }),
    );
    expect(await payments()).toHaveLength(1);

    const txn = await prisma.transaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
      include: { postings: { include: { entries: true } } },
    });
    expect(txn).toMatchObject({
      type: 'SALARY_IN',
      status: 'SUCCESSFUL',
      amount: 150_000n,
    });
    const entries = txn.postings.flatMap((p) => p.entries);
    expect(entries.reduce((s, e) => s + e.amount, 0n)).toBe(0n);

    const salary = await prisma.ledgerAccount.findUniqueOrThrow({
      where: { code: `user:${userId}:salary` },
    });
    expect(salary.balance).toBe(150_000n);
    expect(await ledger.balanceFromEntries(salary.id)).toBe(150_000n);
  });

  it('the poller then sees the same credit on the real statement and does not record it again', async () => {
    const first = await tick().expect(200);
    expect(first.body.data.enqueued).toContain('POLL_SALARY_CREDITS');
    await tick().expect(200);

    const all = await payments();
    expect(all).toHaveLength(1);
    // The poller filled in the movement id on the webhook's record.
    expect(all[0].providerMovementId).toBeTruthy();
  });

  it('processing runs once: one "salary received" email, payment marked processed', async () => {
    await tick().expect(200);
    const [payment] = await payments();
    expect(payment.status).toBe('PROCESSED');
    const mails = await prisma.notification.findMany({
      where: { userId, type: 'SALARY_RECEIVED' },
    });
    expect(mails).toHaveLength(1);
    expect(mails[0].status).toBe('SKIPPED');
  });

  it('a credit seen only by the poller is recorded from the statement', async () => {
    await provider.creditWallet({
      walletReference: walletRef,
      reference: `${creditRef.replace(/_1$/, '_2')}`,
      amount: 200_000n,
      narration: 'Bonus',
    });
    await tick().expect(200);
    await tick().expect(200);

    const all = await payments();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ source: 'POLL', amount: 200_000n });
    expect(all[1].payCycle).toMatch(/^\d{4}-\d{2}$/);
    const balances = await ledger.userBalances(userId);
    expect(balances.salary).toBe(350_000n);
  });

  // ---------------------------------------------------------------- webhook security

  it('rejects bad signatures, stale deliveries and unsigned bodies', async () => {
    const event = { id: `evt_${RUN}_bad`, type: 'ping', data: {} };
    await deliver(event, { secret: 'whsec_wrong' }).expect(400);
    const stale = await deliver(event, {
      t: Math.floor(Date.now() / 1000) - 600,
    }).expect(400);
    expect(stale.body.error.code).toBe('invalid_signature');
    await request(server())
      .post('/api/v1/webhooks/hepaid')
      .send(event)
      .expect(400);
    expect(
      await prisma.webhookEvent.count({ where: { eventId: `evt_${RUN}_bad` } }),
    ).toBe(0);
  });

  // ---------------------------------------------------------------- ledger guards

  it('the ledger refuses unbalanced postings and negative user balances', async () => {
    const salary = await prisma.ledgerAccount.findUniqueOrThrow({
      where: { code: `user:${userId}:salary` },
    });
    const pending = await prisma.$transaction((tx) =>
      ledger.userPayoutPending(tx, userId),
    );

    await expect(
      prisma.$transaction((tx) =>
        ledger.post(tx, {
          kind: 'TRANSFER_RESERVE',
          entries: [
            { accountId: salary.id, amount: -100n },
            { accountId: pending.id, amount: 99n },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(LedgerInvariantError);

    await expect(
      prisma.$transaction((tx) =>
        ledger.post(tx, {
          kind: 'TRANSFER_RESERVE',
          entries: [
            { accountId: salary.id, amount: -350_001n },
            { accountId: pending.id, amount: 350_001n },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(InsufficientBalanceError);

    expect(
      (
        await prisma.ledgerAccount.findUniqueOrThrow({
          where: { id: salary.id },
        })
      ).balance,
    ).toBe(350_000n);
  });

  it('the database refuses edits to ledger history and negative user balances', async () => {
    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { ledgerAccount: { userId } },
    });
    await expect(
      prisma.ledgerEntry.update({
        where: { id: entry.id },
        data: { amount: 1n },
      }),
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.ledgerEntry.delete({ where: { id: entry.id } }),
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.ledgerAccount.update({
        where: { code: `user:${userId}:salary` },
        data: { balance: -1n },
      }),
    ).rejects.toThrow();
  });

  // ---------------------------------------------------------------- idempotency

  it('Idempotency-Key: required, replays the stored response, refuses a different body', async () => {
    const post = (key: string | null, body: object) => {
      const r = request(server())
        .post('/api/v1/e2e-idempotency')
        .set('Authorization', `Bearer ${token}`);
      return (key ? r.set('Idempotency-Key', key) : r).send(body);
    };
    const missing = await post(null, { a: 1 }).expect(400);
    expect(missing.body.error.code).toBe('idempotency_key_required');

    const key = `e2e-${RUN}-key-1`;
    const first = await post(key, { a: 1, b: 2 }).expect(201);
    const replay = await post(key, { b: 2, a: 1 }).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(first.body.data).toMatchObject({ calls: 1, amount: 150_000 });

    const reused = await post(key, { a: 2 }).expect(422);
    expect(reused.body.error.code).toBe('idempotency_key_reused');

    const other = await post(`e2e-${RUN}-key-2`, { a: 1, b: 2 }).expect(201);
    expect(other.body.data.calls).toBe(2);
  });
});
