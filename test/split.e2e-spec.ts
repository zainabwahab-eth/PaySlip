import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../src/providers/payment-provider.js';
import { SalaryAccountService } from '../src/salary-account/salary-account.service.js';
import { signHePaidPayload } from '../src/salary-intake/webhook-signature.js';
import { setupApp } from '../src/setup-app.js';
import { SplitEngineService } from '../src/split-engine/split-engine.service.js';
import { TransfersService } from '../src/transfers/transfers.service.js';
import { deleteTestUsers } from './helpers.js';

/**
 * The split engine end to end against the real HePaid sandbox: a real
 * customer wallet, real credits from the organisation balance, the real
 * poller and job runner, and real transfers to the sandbox account (Sterling
 * 232 / 0068687503). Failures are ones HePaid really produces:
 * `validation_failed` (a transfer under ₦1) and `insufficient_balance` (money
 * that left the HePaid wallet through another channel). The only thing the
 * test plays is HePaid's webhook sender (signed with a test secret).
 */
const WEBHOOK_SECRET = vi.hoisted(() => {
  const secret = `whsec_e2e_${Math.random().toString(36).slice(2)}${Date.now()}`;
  process.env.HEPAID_WEBHOOK_SECRET = secret;
  return secret;
});
const RUN = randomBytes(4).toString('hex');
const TAG = `e2e-${RUN}-`;
const PREFIX = process.env.HEPAID_REF_PREFIX ?? 'zw_';
const email = (label: string) => `delivered+${TAG}${label}@resend.dev`;
const SANDBOX = { bankCode: '232', accountNumber: '0068687503' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Amounts. The sandbox gateway refuses a transfer that repeats an earlier one
 * (same account and amount) with "Duplicate request", and every candidate
 * pays the same sandbox account, so each run uses its own odd amounts.
 */
const jitter = () => BigInt(1 + Math.floor(Math.random() * 899));
const SALARY = 300_000n; // ₦3,000
const MUM1 = 50_000n + jitter(); // Mum's fixed amount for the automatic split
const RENT1 = SALARY / 10n; // 10% of the salary
const SAVINGS = 100_000n;
const REM1 = SALARY - MUM1 - RENT1 - SAVINGS;
const MUM2 = 41_000n + jitter(); // Mum's amount after an edit, for Run Now
const TINY = REM1 / 10_000n; // 0.01%: under HePaid's ₦1 minimum
const RENT2 = REM1 / 10n;
const SAL2 = REM1 - MUM2 - RENT2; // the tiny transfer is released
const HEPAID_AFTER_2 = SALARY - MUM1 - MUM2;
const OUTSIDE = HEPAID_AFTER_2 - 5_000n; // leaves ₦50 in the HePaid wallet
const RENT3 = SAL2 / 10n;
const SAL3 = SAL2 - RENT3; // Mum's transfer is refused and released
const SALARY2 = 10_000n;
const DUP = 2_000n + jitter(); // sent twice in one run
const n = (k: bigint) => Number(k);
/** Sandbox transfers can stay Pending for minutes. */
const SETTLE_MS = 20 * 60_000;

describe('Split engine, transfers and reconciliation (e2e, live sandbox)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let provider: PaymentProvider;
  let transfers: TransfersService;
  let ip = 0;
  let ada = { id: '', token: '' };
  let bayo = { id: '', token: '' };
  let walletRef = '';
  const ids = {
    rent: '',
    savings: '',
    mum: '',
    tiny: '',
    mumRule: '',
    rentRule: '',
    savingsRule: '',
    tinyRule: '',
  };
  const webhookEventIds: string[] = [];

  const server = () => app.getHttpServer();
  const nextIp = () => `10.55.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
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
      const r = request(server())
        .post(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp());
      if (key) r.set('Idempotency-Key', key);
      return r.send(body);
    },
  });
  const tick = () =>
    request(server())
      .post('/api/v1/internal/cron/tick')
      .set('X-Cron-Secret', process.env.CRON_SECRET!)
      .expect(200);

  async function waitFor<T>(
    fn: () => Promise<T | null | undefined | false>,
    ms = 25_000,
    every = 500,
  ): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('Timed out waiting');
      await sleep(every);
    }
  }

  const balances = async () => {
    const rows = await prisma.ledgerAccount.findMany({
      where: { userId: ada.id },
    });
    const of = (type: string) =>
      rows.filter((r) => r.type === type).reduce((s, r) => s + r.balance, 0n);
    const wallet = (id: string) =>
      rows.find((r) => r.walletId === id)?.balance ?? 0n;
    return {
      salary: of('USER_SALARY'),
      wallets: of('USER_WALLET'),
      payout: of('USER_PAYOUT_PENDING'),
      rent: wallet(ids.rent),
      savings: wallet(ids.savings),
    };
  };

  /** Re-reads every unsettled transfer at HePaid until none is left (sandbox: about 2 s). */
  const settleTransfers = () =>
    waitFor(
      async () => {
        const open = await prisma.transfer.findMany({
          where: { userId: ada.id, status: { in: ['QUEUED', 'SUBMITTED'] } },
        });
        for (const t of open) await transfers.reconcile(t.id);
        return open.length === 0;
      },
      SETTLE_MS,
      5_000,
    ).then(refreshSession);

  async function makeUser(label: string, tier: 'TIER_0' | 'TIER_2') {
    const crypto = app.get(FieldEncryptionService);
    const user = await prisma.user.create({
      data: {
        firstName: label === 'ada' ? 'Ada' : 'Bayo',
        lastName: 'Test',
        email: email(label),
        passwordHash: await hashPassword('Str0ngPass'),
        emailVerifiedAt: new Date(),
        country: 'NG',
        tier,
        ...(tier === 'TIER_2' && {
          kycStatus: 'APPROVED',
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
        }),
      },
    });
    const signin = await request(server())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', nextIp())
      .send({ email: email(label), password: 'Str0ngPass' });
    expect(signin.status).toBe(200);
    return { id: user.id, token: signin.body.data.accessToken as string };
  }

  /** Access tokens last 15 minutes and sandbox transfers can take minutes: sign in again. */
  async function refreshSession() {
    const signin = await request(server())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', nextIp())
      .send({ email: email('ada'), password: 'Str0ngPass' });
    expect(signin.status).toBe(200);
    ada.token = signin.body.data.accessToken;
  }

  async function createRule(body: object): Promise<string> {
    const res = await as(ada).post('/split-rules', body);
    expect(res.status).toBe(201);
    const id = res.body.data.id as string;
    const act = await as(ada).post(`/split-rules/${id}/activate`, {
      confirm: true,
    });
    expect(act.status).toBe(200);
    return id;
  }

  async function credit(label: string, kobo: bigint) {
    const reference = `${PREFIX}e2e_${RUN}_${label}`;
    await provider.creditWallet({
      walletReference: walletRef,
      reference,
      amount: kobo,
      narration: 'Salary',
    });
    return reference;
  }

  /** Invariants 1, 2 and 4 for this user, recomputed from the entries. */
  async function assertLedgerInvariants() {
    const txns = await prisma.transaction.findMany({
      where: { userId: ada.id },
      include: { postings: { include: { entries: true } } },
    });
    for (const t of txns)
      for (const p of t.postings)
        expect(p.entries.reduce((s, e) => s + e.amount, 0n)).toBe(0n);
    const accounts = await prisma.ledgerAccount.findMany({
      where: { userId: ada.id },
      include: { entries: { select: { amount: true } } },
    });
    for (const a of accounts) {
      const sum = a.entries.reduce((s, e) => s + e.amount, 0n);
      expect(a.balance).toBe(sum);
      expect(a.balance).toBeGreaterThanOrEqual(0n);
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    provider = app.get(PAYMENT_PROVIDER);
    transfers = app.get(TransfersService);

    ada = await makeUser('ada', 'TIER_2');
    bayo = await makeUser('bayo', 'TIER_0');
    const salaryAccounts = app.get(SalaryAccountService);
    await prisma.$transaction((tx) => salaryAccounts.createPending(ada.id, tx));
    const account = await salaryAccounts.provision(ada.id);
    expect(account.status).toBe('ACTIVE');
    walletRef = account.providerReference;
  }, 60_000);

  beforeEach(async () => {
    if (ada.id) await refreshSession();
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

  // ---------------------------------------------------------------- set-up

  it('Run Now refuses with no active rules, below TIER_2, without a key, and with nothing unallocated', async () => {
    const noRules = await as(ada).post('/split/run', {}, `k-${RUN}-0`);
    expect(noRules.status).toBe(422);
    expect(noRules.body.error.code).toBe('no_active_rules');

    const tier0 = await as(bayo).post('/split/run', {}, `k-${RUN}-b`);
    expect(tier0.status).toBe(403);
    expect(tier0.body.error.code).toBe('kyc_required');

    // Wallets and a beneficiary through the API (the beneficiary passes real name enquiry).
    for (const [key, name, category] of [
      ['rent', 'Rent', 'RENT'],
      ['savings', 'Savings', 'SAVINGS'],
    ] as const) {
      const w = await as(ada).post('/wallets', { name, category });
      expect(w.status).toBe(201);
      ids[key] = w.body.data.id;
    }
    const mum = await as(ada).post('/beneficiaries', {
      name: 'Mum',
      category: 'FAMILY',
      ...SANDBOX,
    });
    expect(mum.status).toBe(201);
    ids.mum = mum.body.data.id;

    ids.mumRule = await createRule({
      name: 'Mum monthly',
      destinationType: 'BENEFICIARY',
      destinationId: ids.mum,
      method: 'FIXED',
      fixedAmount: n(MUM1),
      priority: 1,
    });
    ids.rentRule = await createRule({
      name: 'Rent 10%',
      destinationType: 'WALLET',
      destinationId: ids.rent,
      method: 'PERCENTAGE',
      percentageBps: 1000,
      priority: 2,
    });
    ids.savingsRule = await createRule({
      name: 'Savings',
      destinationType: 'WALLET',
      destinationId: ids.savings,
      method: 'FIXED',
      fixedAmount: n(SAVINGS),
      priority: 3,
    });

    const noKey = await as(ada).post('/split/run', {});
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('idempotency_key_required');

    const nothing = await as(ada).post('/split/run', {}, `k-${RUN}-1`);
    expect(nothing.status).toBe(422);
    expect(nothing.body.error.code).toBe('nothing_to_split');
    expect(
      await prisma.splitExecution.count({ where: { userId: ada.id } }),
    ).toBe(0);

    const preview = await as(ada).post('/split/preview', {});
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      basis: 'UNALLOCATED',
      availableAmount: 0,
      activeRules: 3,
      canRunNow: false,
      runNowBlocker: 'nothing_to_split',
    });
  }, 60_000);

  // ---------------------------------------------------------------- automatic split
  //
  // Sandbox transfers can stay Pending for many minutes, so each scenario
  // checks what is decided at once (allocations, reserves, refusals at
  // create) and the last test waits once for every transfer to settle.

  let autoId = '';
  let paymentId = '';
  let manualId = '';
  let dupRunId = '';
  let tinyTransferId = '';

  it('a real ₦3,000 salary is split automatically: wallets credited at once, the transfer sent and pending', async () => {
    await credit('salary1', SALARY);
    await tick();

    const execution = await waitFor(() =>
      prisma.splitExecution.findFirst({
        where: { userId: ada.id, trigger: 'AUTO' },
        include: { allocations: { orderBy: { position: 'asc' } } },
      }),
    );
    autoId = execution.id;
    paymentId = execution.salaryPaymentId!;
    expect(execution).toMatchObject({
      baseAmount: SALARY,
      availableAmount: SALARY,
      totalToWallets: RENT1 + SAVINGS,
      totalToBeneficiaries: MUM1,
      remainingAmount: REM1,
    });
    expect(
      execution.allocations.map((a) => [
        a.ruleName,
        a.allocatedAmount,
        a.status,
      ]),
    ).toEqual([
      ['Mum monthly', MUM1, 'PENDING'],
      ['Rent 10%', RENT1, 'SUCCESSFUL'],
      ['Savings', SAVINGS, 'SUCCESSFUL'],
    ]);
    expect(await balances()).toMatchObject({
      salary: REM1,
      rent: RENT1,
      savings: SAVINGS,
    });

    // Sent to HePaid with its deterministic reference, which is also the Idempotency-Key.
    const transfer = await prisma.transfer.findFirstOrThrow({
      where: { userId: ada.id },
      include: { attempts: true },
    });
    expect(transfer.reference).toBe(
      `${PREFIX}trf_${execution.reference}_${ids.mumRule}`,
    );
    expect(transfer.accountNumberMasked).toMatch(/7503$/);
    expect(['SUBMITTED', 'SUCCEEDED']).toContain(transfer.status);
    expect(transfer.attempts[0]).toMatchObject({
      kind: 'CREATE',
      outcome: 'ACCEPTED',
    });
    await assertLedgerInvariants();
  }, 90_000);

  it('processing the same salary again creates no second execution', async () => {
    const engine = app.get(SplitEngineService);
    expect(await engine.runAuto(paymentId)).toEqual({
      ran: false,
      reason: 'already_split',
    });
    await Promise.all([engine.runAuto(paymentId), engine.runAuto(paymentId)]);
    await tick();
    expect(
      await prisma.splitExecution.count({ where: { userId: ada.id } }),
    ).toBe(1);
    expect(await prisma.transfer.count({ where: { userId: ada.id } })).toBe(1);
  }, 60_000);

  it('history and detail show the allocation breakdown; the rule shows its history', async () => {
    const list = await as(ada).get('/split/executions');
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0]).toMatchObject({
      id: autoId,
      trigger: 'AUTO',
      salaryAmount: n(SALARY),
      remainingAmount: n(REM1),
      allocationCount: 3,
    });

    const detail = await as(ada).get(`/split/executions/${autoId}`);
    expect(detail.status).toBe(200);
    const [mum, rent] = detail.body.data.allocations;
    expect(mum).toMatchObject({
      requestedAmount: n(MUM1),
      allocatedAmount: n(MUM1),
      destination: { type: 'BENEFICIARY', name: 'Mum' },
      transfer: { accountNumberMasked: expect.stringMatching(/7503$/) },
    });
    expect(mum.transactionReference).toMatch(/^PS/);
    expect(rent).toMatchObject({
      status: 'SUCCESSFUL',
      allocatedAmount: n(RENT1),
    });

    expect((await as(bayo).get(`/split/executions/${autoId}`)).status).toBe(
      404,
    );

    const rule = await as(ada).get(`/split-rules/${ids.mumRule}`);
    expect(rule.body.data.history).toHaveLength(1);
    expect(rule.body.data.history[0]).toMatchObject({
      executionId: autoId,
      allocatedAmount: n(MUM1),
    });

    const baseline = await as(ada).post('/split/preview', {
      basis: 'LAST_SALARY',
    });
    expect(baseline.body.data).toMatchObject({
      baseAmount: n(SALARY),
      totalAllocated: n(SALARY - REM1),
      remaining: n(REM1),
    });
  });

  // ---------------------------------------------------------------- Run Now + validation_failed

  it('Run Now splits the unallocated salary once per key; a transfer under ₦1 is refused by HePaid (validation_failed) and released', async () => {
    const tiny = await as(ada).post('/beneficiaries', {
      name: 'Tiny',
      category: 'OTHER',
      ...SANDBOX,
    });
    ids.tiny = tiny.body.data.id;
    ids.tinyRule = await createRule({
      name: 'Tiny',
      destinationType: 'BENEFICIARY',
      destinationId: ids.tiny,
      method: 'PERCENTAGE',
      percentageBps: 1, // 0.01% of the unallocated amount: below HePaid's ₦1 minimum
      priority: 1,
    });

    // A new amount for Mum (an active rule: needs confirm), so the gateway
    // does not see a repeat of the first transfer.
    const edit = await as(ada).patch(`/split-rules/${ids.mumRule}`, {
      fixedAmount: n(MUM2),
      confirm: true,
    });
    expect(edit.status).toBe(200);

    const preview = await as(ada).post('/split/preview', {});
    expect(preview.body.data).toMatchObject({
      availableAmount: n(REM1),
      canRunNow: true,
    });

    const key = `k-${RUN}-run-1`;
    const run = await as(ada).post('/split/run', {}, key);
    expect(run.status).toBe(201);
    manualId = run.body.data.id;
    expect(run.body.data).toMatchObject({
      trigger: 'MANUAL',
      baseAmount: n(REM1),
    });
    expect(
      run.body.data.allocations.map(
        (a: { ruleName: string; requestedAmount: number }) => [
          a.ruleName,
          a.requestedAmount,
        ],
      ),
    ).toEqual([
      ['Mum monthly', n(MUM2)],
      ['Tiny', n(TINY)],
      ['Rent 10%', n(RENT2)],
      ['Savings', n(SAVINGS)],
    ]);
    expect(run.body.data.allocations[3]).toMatchObject({
      status: 'SKIPPED',
      skipReason: 'INSUFFICIENT_FUNDS',
      availableBefore: n(REM1 - MUM2 - TINY - RENT2),
    });

    // The same key again: the stored answer, no second run.
    const replay = await as(ada).post('/split/run', {}, key);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data.id).toBe(manualId);
    expect(
      await prisma.splitExecution.count({
        where: { userId: ada.id, trigger: 'MANUAL' },
      }),
    ).toBe(1);

    const tinyTransfer = await prisma.transfer.findFirstOrThrow({
      where: { beneficiaryId: ids.tiny },
      include: { attempts: true, transaction: true },
    });
    tinyTransferId = tinyTransfer.id;
    expect(tinyTransfer.status).toBe('FAILED');
    expect(tinyTransfer.failureReason).toBe('validation_failed');
    expect(tinyTransfer.attempts[0]).toMatchObject({
      kind: 'CREATE',
      outcome: 'REJECTED',
      errorCode: 'validation_failed',
    });
    expect(tinyTransfer.transaction.status).toBe('FAILED');
    // Mum and Rent were taken; the tiny transfer's amount is back.
    expect(await balances()).toMatchObject({
      salary: SAL2,
      rent: RENT1 + RENT2,
    });
    await waitFor(() =>
      prisma.notification.findUnique({
        where: { dedupeKey: `transfer_failed:${tinyTransfer.id}` },
      }),
    );
    await assertLedgerInvariants();
  }, 90_000);

  // ---------------------------------------------------------------- insufficient_balance

  it('when the HePaid wallet holds less than the ledger (money left another way), the transfer fails with insufficient_balance and is released', async () => {
    await as(ada).post(`/split-rules/${ids.tinyRule}/pause`);
    // Money leaves the HePaid wallet outside PaySplit (a real sandbox transfer).
    await provider.createTransfer({
      reference: `${PREFIX}e2e_${RUN}_outside`,
      amount: OUTSIDE,
      recipient: {
        ...SANDBOX,
        bankName: null,
        accountName: 'DAMILARE SAMUEL OGUNNAIKE',
      },
      narration: 'Outside PaySplit',
      sourceWallet: walletRef,
    });

    const run = await as(ada).post('/split/run', {}, `k-${RUN}-run-2`);
    expect(run.status).toBe(201);
    const mum = run.body.data.allocations.find(
      (a: { ruleName: string }) => a.ruleName === 'Mum monthly',
    );
    expect(mum.status).toBe('FAILED');
    expect(mum.transfer).toMatchObject({
      status: 'FAILED',
      failureReason: 'insufficient_balance',
    });
    // Nothing is pending in this run, so its status is final straight away.
    expect(run.body.data.status).toBe('PARTIALLY_COMPLETED');
    // Only Rent was paid; Mum's amount came back to the salary balance.
    expect((await balances()).salary).toBe(SAL3);
    await assertLedgerInvariants();
    expect(
      await prisma.auditLog.count({
        where: { action: 'transfer.failed', targetType: 'transfer' },
      }),
    ).toBeGreaterThanOrEqual(2);
  }, 60_000);

  // ---------------------------------------------------------------- webhooks

  it('transfer webhooks run the same reconciliation; unknown references are noted, nothing changes twice', async () => {
    const t = await prisma.transfer.findUniqueOrThrow({
      where: { id: tinyTransferId },
    });
    const send = (id: string, reference: string) => {
      webhookEventIds.push(id);
      const raw = JSON.stringify({
        id,
        type: 'transfer.failed',
        mode: 'Test',
        data: { reference, status: 'Failed' },
      });
      return request(server())
        .post('/api/v1/webhooks/hepaid')
        .set('Content-Type', 'application/json')
        .set('HePaid-Signature', signHePaidPayload(raw, WEBHOOK_SECRET))
        .send(raw)
        .expect(200);
    };
    const postingsBefore = await prisma.posting.count({
      where: { transactionId: t.transactionId },
    });
    await send(`evt_${RUN}_t1`, t.reference);
    await send(`evt_${RUN}_t2`, `${PREFIX}trf_unknown_${RUN}`);
    const [known, unknown] = await Promise.all([
      waitFor(() =>
        prisma.webhookEvent.findFirst({
          where: { eventId: `evt_${RUN}_t1`, processedAt: { not: null } },
        }),
      ),
      waitFor(() =>
        prisma.webhookEvent.findFirst({
          where: { eventId: `evt_${RUN}_t2`, processedAt: { not: null } },
        }),
      ),
    ]);
    expect(known.error).toBeNull();
    expect(unknown.error).toBe('unknown_transfer');
    expect(
      await prisma.posting.count({ where: { transactionId: t.transactionId } }),
    ).toBe(postingsBefore);
  }, 60_000);

  // ---------------------------------------------------------------- pay cycle

  it('a second salary in the same pay cycle is recorded but not split automatically', async () => {
    await credit('salary2', SALARY2);
    await tick();
    const second = await waitFor(() =>
      prisma.salaryPayment.findFirst({
        where: { userId: ada.id, id: { not: paymentId }, status: 'PROCESSED' },
      }),
    );
    expect(second.amount).toBe(SALARY2);
    expect(
      await prisma.splitExecution.count({
        where: { userId: ada.id, trigger: 'AUTO' },
      }),
    ).toBe(1);
    expect((await balances()).salary).toBe(SAL3 + SALARY2);
    await assertLedgerInvariants();
  }, 60_000);

  // ---------------------------------------------------------------- failed after pending (sent here, checked below)

  it('two identical transfers in one run are both accepted by HePaid and pending', async () => {
    // Only the two new rules run.
    for (const id of [ids.mumRule, ids.rentRule, ids.savingsRule])
      expect((await as(ada).post(`/split-rules/${id}/pause`)).status).toBe(200);
    for (const label of ['Dad', 'Uncle']) {
      const b = await as(ada).post('/beneficiaries', {
        name: label,
        category: 'FAMILY',
        ...SANDBOX,
      });
      expect(b.status).toBe(201);
      await createRule({
        name: label,
        destinationType: 'BENEFICIARY',
        destinationId: b.body.data.id,
        method: 'FIXED',
        fixedAmount: n(DUP),
        priority: 5,
      });
    }
    const run = await as(ada).post('/split/run', {}, `k-${RUN}-run-3`);
    expect(run.status).toBe(201);
    dupRunId = run.body.data.id;
    expect(
      run.body.data.allocations.map(
        (a: { transfer: { status: string } }) => a.transfer.status,
      ),
    ).toEqual(['SUBMITTED', 'SUBMITTED']);
    expect((await balances()).salary).toBe(SAL3 + SALARY2 - 2n * DUP);
  }, 60_000);

  // ---------------------------------------------------------------- settlement

  it(
    'once HePaid settles: SUCCESSFUL / PARTIALLY_COMPLETED, the gateway-failed duplicate is released, and the ledger matches HePaid',
    async () => {
      await settleTransfers();

      const statuses = async (id: string) =>
        (
          await prisma.splitAllocation.findMany({
            where: { executionId: id },
            orderBy: { position: 'asc' },
          })
        ).map((a) => a.status);
      const exec = (id: string) =>
        prisma.splitExecution.findUniqueOrThrow({ where: { id } });

      // Automatic split: everything succeeded.
      expect(await statuses(autoId)).toEqual([
        'SUCCESSFUL',
        'SUCCESSFUL',
        'SUCCESSFUL',
      ]);
      expect((await exec(autoId)).status).toBe('SUCCESSFUL');
      expect((await exec(autoId)).completedAt).toBeTruthy();
      // Run Now: Mum paid, the tiny transfer failed, Rent paid, Savings skipped.
      expect(await statuses(manualId)).toEqual([
        'SUCCESSFUL',
        'FAILED',
        'SUCCESSFUL',
        'SKIPPED',
      ]);
      expect((await exec(manualId)).status).toBe('PARTIALLY_COMPLETED');

      // The duplicate pair: the gateway failed one after accepting it.
      expect((await statuses(dupRunId)).sort()).toEqual([
        'FAILED',
        'SUCCESSFUL',
      ]);
      expect((await exec(dupRunId)).status).toBe('PARTIALLY_COMPLETED');
      const failed = await prisma.transfer.findFirstOrThrow({
        where: { userId: ada.id, status: 'FAILED', amount: DUP },
        include: { attempts: true, transaction: true },
      });
      expect(failed.attempts[0]).toMatchObject({
        kind: 'CREATE',
        outcome: 'ACCEPTED',
      });
      expect(failed.attempts.at(-1)).toMatchObject({
        kind: 'STATUS',
        outcome: 'FAILED',
      });
      expect(failed.transaction.status).toBe('FAILED');
      await waitFor(() =>
        prisma.notification.findUnique({
          where: { dedupeKey: `transfer_failed:${failed.id}` },
        }),
      );

      // Nothing left reserved; one DUP was paid, the other came back.
      const b = await balances();
      expect(b).toMatchObject({
        salary: SAL3 + SALARY2 - DUP,
        payout: 0n,
        rent: RENT1 + RENT2 + RENT3,
        savings: SAVINGS,
      });
      // Our ledger and HePaid's real wallet balance differ by exactly the
      // money the test moved outside PaySplit.
      await waitFor(async () => {
        const w = await provider.getWallet(walletRef);
        return w?.balance?.inTransit === 0n;
      });
      const w = await provider.getWallet(walletRef);
      expect(b.salary + b.wallets + b.payout - w!.balance!.available).toBe(
        OUTSIDE,
      );
      await assertLedgerInvariants();

      // Summary emails once each final status was reached; Mum's rule history.
      for (const id of [autoId, manualId, dupRunId])
        await waitFor(() =>
          prisma.notification.findUnique({
            where: { dedupeKey: `split_summary:${id}` },
          }),
        );
      const rule = await as(ada).get(`/split-rules/${ids.mumRule}`);
      expect(
        rule.body.data.history.map((h: { status: string }) => h.status),
      ).toEqual(['FAILED', 'SUCCESSFUL', 'SUCCESSFUL']);
    },
    SETTLE_MS + 120_000,
  );
});
