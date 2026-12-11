import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { lagosDate } from '../src/common/lagos-time.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../src/providers/payment-provider.js';
import { SalaryAccountService } from '../src/salary-account/salary-account.service.js';
import { setupApp } from '../src/setup-app.js';
import { TransfersService } from '../src/transfers/transfers.service.js';
import { deleteTestUsers } from './helpers.js';

/**
 * History, receipts, statements, the dashboard and email preferences against
 * real data: a real HePaid wallet, a real salary credit from the organisation
 * balance, the real poller and an automatic split with one real transfer to
 * the sandbox account. Every number is checked against the ledger.
 */
const RUN = randomBytes(4).toString('hex');
const TAG = `e2e-${RUN}-`;
const PREFIX = process.env.HEPAID_REF_PREFIX ?? 'zw_';
const email = (label: string) => `delivered+${TAG}${label}@resend.dev`;
const SANDBOX = { bankCode: '232', accountNumber: '0068687503' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The sandbox refuses a transfer that repeats an earlier amount to the same account. */
const MUM = 30_000n + BigInt(1 + Math.floor(Math.random() * 899));
const SALARY = 200_000n; // ₦2,000
const RENT = SALARY / 10n;
const SAVINGS = 50_000n;
const SETTLE_MS = 20 * 60_000;
const n = (k: bigint) => Number(k);

describe('Transactions, receipts, statements, dashboard and preferences (e2e, live sandbox)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let ip = 0;
  let ada = { id: '', token: '' };
  let bayo = { id: '', token: '' };
  let walletRef = '';
  const ids = { rent: '', savings: '', mum: '' };
  const refs = { salary: '', rent: '', transfer: '' };
  const today = lagosDate(new Date());

  const server = () => app.getHttpServer();
  const nextIp = () => `10.56.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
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
    post: (url: string, body: object = {}) =>
      request(server())
        .post(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp())
        .send(body),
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

  async function makeUser(label: string, tier: 'TIER_0' | 'TIER_2') {
    const crypto = app.get(FieldEncryptionService);
    const nin = `7${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
    const user = await prisma.user.create({
      data: {
        firstName: label === 'ada' ? 'Ada' : 'Bayo',
        lastName: 'Test',
        email: email(label),
        passwordHash: await hashPassword('Str0ngPass'),
        emailVerifiedAt: new Date(),
        country: 'NG',
        tier,
        expectedSalaryDay: 25,
        ...(tier === 'TIER_2' && {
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
    return { id: user.id, token: await signIn(label) };
  }

  async function signIn(label: string): Promise<string> {
    const res = await request(server())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', nextIp())
      .send({ email: email(label), password: 'Str0ngPass' });
    expect(res.status).toBe(200);
    return res.body.data.accessToken as string;
  }

  async function createRule(body: object): Promise<void> {
    const res = await as(ada).post('/split-rules', body);
    expect(res.status).toBe(201);
    const act = await as(ada).post(
      `/split-rules/${res.body.data.id}/activate`,
      { confirm: true },
    );
    expect(act.status).toBe(200);
  }

  /** Ledger balances recomputed from the entries (not the cached column). */
  async function ledger() {
    const accounts = await prisma.ledgerAccount.findMany({
      where: { userId: ada.id },
      include: { entries: { select: { amount: true } } },
    });
    const sum = (pred: (a: (typeof accounts)[number]) => boolean) =>
      accounts
        .filter(pred)
        .reduce((s, a) => s + a.entries.reduce((x, e) => x + e.amount, 0n), 0n);
    return {
      salary: sum((a) => a.type === 'USER_SALARY'),
      wallets: sum((a) => a.type === 'USER_WALLET'),
      payout: sum((a) => a.type === 'USER_PAYOUT_PENDING'),
      rent: sum((a) => a.walletId === ids.rent),
    };
  }

  /** The dashboard agrees with the ledger and with what the bank confirmed. */
  async function expectDashboardMatchesLedger() {
    const res = await as(ada).get('/dashboard');
    expect(res.status).toBe(200);
    const d = res.body.data;
    const l = await ledger();
    const settled = await prisma.transfer.aggregate({
      where: { userId: ada.id, status: { in: ['SUCCEEDED', 'REVERSED'] } },
      _sum: { amount: true, fee: true },
    });
    expect(d.balances).toEqual({
      salary: n(l.salary),
      wallets: n(l.wallets),
      inTransit: n(l.payout),
      total: n(l.salary + l.wallets + l.payout),
    });
    expect(d.thisMonth).toMatchObject({
      salaryReceived: n(SALARY), // allocations are not income
      toWallets: n(RENT + SAVINGS),
      toBeneficiaries: n(settled._sum.amount ?? 0n), // only what the bank confirmed
      fees: n(settled._sum.fee ?? 0n),
    });
    expect(d.thisMonth.totalAllocated).toBe(
      d.thisMonth.toWallets + d.thisMonth.toBeneficiaries + d.thisMonth.fees,
    );
    // A new user: everything happened today, so today's cash flow is this month's.
    const { month: _month, ...monthFigures } = d.thisMonth;
    const day = await as(ada).get(
      `/dashboard/cash-flow?from=${today}&to=${today}&granularity=day`,
    );
    expect(day.status).toBe(200);
    expect(day.body.data.points).toEqual([{ period: today, ...monthFigures }]);
    expect(day.body.data.totals).toEqual({
      period: `${today}..${today}`,
      ...monthFigures,
    });
    const months = await as(ada).get('/dashboard/cash-flow?granularity=month');
    expect(months.body.data.points).toHaveLength(6);
    expect(months.body.data.points[5]).toEqual({
      ...monthFigures,
      period: d.thisMonth.month,
    });
    return d;
  }

  async function expectStatementReconciles(walletId?: string) {
    const q = `/statements?from=${today}&to=${today}${walletId ? `&walletId=${walletId}` : ''}`;
    const res = await as(ada).get(q);
    expect(res.status).toBe(200);
    const s = res.body.data;
    const l = await ledger();
    expect(s.openingBalance).toBe(0); // a new user: nothing before today
    expect(s.closingBalance).toBe(n(walletId ? l.rent : l.salary));
    expect(s.closingBalance).toBe(
      s.openingBalance + s.totalCredits - s.totalDebits,
    );
    const lineSum = s.lines.reduce(
      (x: number, line: { amount: number }) => x + line.amount,
      0,
    );
    expect(s.openingBalance + lineSum).toBe(s.closingBalance);
    expect(s.lines.at(-1)?.balance ?? 0).toBe(s.closingBalance);
    return s;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    ada = await makeUser('ada', 'TIER_2');
    bayo = await makeUser('bayo', 'TIER_0');
    const salaryAccounts = app.get(SalaryAccountService);
    await prisma.$transaction((tx) => salaryAccounts.createPending(ada.id, tx));
    const account = await salaryAccounts.provision(ada.id);
    expect(account.status).toBe('ACTIVE');
    walletRef = account.providerReference;
  }, 60_000);

  beforeEach(async () => {
    if (ada.id) ada.token = await signIn('ada');
  });

  afterAll(async () => {
    await deleteTestUsers(prisma, TAG);
    await app.close();
  });

  it('a new user: empty history, zero dashboard, a setup checklist, preferences all on', async () => {
    const list = await as(ada).get('/transactions');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
    expect(list.body.meta.total).toBe(0);

    const dash = await as(ada).get('/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.data).toMatchObject({
      firstName: 'Ada',
      salaryAccount: { status: 'ACTIVE' },
      balances: { salary: 0, wallets: 0, inTransit: 0, total: 0 },
      nextExpectedSalaryDate: { label: 'expected' },
      nextExpectedSplitDate: null,
      canRunNow: false,
      runNowBlocker: 'no_active_rules',
    });
    expect(dash.body.data.monthly).toHaveLength(6);
    const flow = await as(ada).get('/dashboard/cash-flow');
    expect(flow.status).toBe(200);
    expect(flow.body.data.granularity).toBe('day');
    expect(flow.body.data.points).toHaveLength(30);
    expect(flow.body.data.totals.salaryReceived).toBe(0);
    const tooLong = await as(ada).get(
      '/dashboard/cash-flow?from=2026-01-01&to=2026-12-31&granularity=day',
    );
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('invalid_date_range');
    expect(dash.body.data.setup.complete).toBe(false);
    expect(
      dash.body.data.setup.steps.find(
        (s: { key: string }) => s.key === 'SALARY_INCOME',
      ).done,
    ).toBe(false);

    const prefs = await as(ada).get('/me/notification-preferences');
    expect(prefs.status).toBe(200);
    expect(prefs.body.data).toMatchObject({
      salaryReceived: true,
      splitSummary: true,
      transferReceipt: true,
      transferFailed: true,
    });
    expect(prefs.body.data.mandatory.length).toBeGreaterThan(0);

    const bad = await as(ada).patch('/me/notification-preferences', {
      splitSummary: 'no',
    });
    expect(bad.status).toBe(400);
    // Turn the split summary off: it must not be sent; the transfer receipt stays on.
    const off = await as(ada).patch('/me/notification-preferences', {
      splitSummary: false,
    });
    expect(off.status).toBe(200);
    expect(off.body.data).toMatchObject({
      splitSummary: false,
      transferReceipt: true,
    });
  }, 60_000);

  it('a real salary is split: history, filters and detail reflect it', async () => {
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
    await createRule({
      name: 'Mum monthly',
      destinationType: 'BENEFICIARY',
      destinationId: ids.mum,
      method: 'FIXED',
      fixedAmount: n(MUM),
      priority: 1,
    });
    await createRule({
      name: 'Rent 10%',
      destinationType: 'WALLET',
      destinationId: ids.rent,
      method: 'PERCENTAGE',
      percentageBps: 1000,
      priority: 2,
    });
    await createRule({
      name: 'Savings',
      destinationType: 'WALLET',
      destinationId: ids.savings,
      method: 'FIXED',
      fixedAmount: n(SAVINGS),
      priority: 3,
    });

    const provider = app.get<PaymentProvider>(PAYMENT_PROVIDER);
    await provider.creditWallet({
      walletReference: walletRef,
      reference: `${PREFIX}e2e_${RUN}_hist_salary`,
      amount: SALARY,
      narration: 'Salary',
    });
    await tick();
    await waitFor(() =>
      prisma.splitExecution.findFirst({
        where: { userId: ada.id, trigger: 'AUTO' },
      }),
    );

    const all = await as(ada).get('/transactions?limit=50');
    expect(all.status).toBe(200);
    const types = all.body.data.map((t: { type: string }) => t.type).sort();
    expect(types).toEqual([
      'BENEFICIARY_TRANSFER',
      'SALARY_IN',
      'WALLET_ALLOCATION',
      'WALLET_ALLOCATION',
    ]);
    const find = (pred: (t: Record<string, any>) => boolean) =>
      all.body.data.find(pred);
    refs.salary = find((t) => t.type === 'SALARY_IN').reference;
    refs.rent = find((t) => t.counterparty.id === ids.rent).reference;
    const transfer = find((t) => t.type === 'BENEFICIARY_TRANSFER');
    refs.transfer = transfer.reference;
    expect(transfer).toMatchObject({
      direction: 'OUT',
      amount: n(MUM),
      counterparty: { type: 'BENEFICIARY', id: ids.mum, name: 'Mum' },
    });
    expect(['PENDING', 'PROCESSING', 'SUCCESSFUL']).toContain(transfer.status);
    expect(find((t) => t.counterparty.id === ids.rent)).toMatchObject({
      direction: 'INTERNAL',
      amount: n(RENT),
      status: 'SUCCESSFUL',
      counterparty: { type: 'WALLET', name: 'Rent' },
    });

    // Filters
    const count = async (q: string) => {
      const r = await as(ada).get(`/transactions?${q}`);
      expect(r.status).toBe(200);
      return r.body.meta.total as number;
    };
    expect(await count('direction=INTERNAL')).toBe(2);
    expect(await count('direction=IN')).toBe(1);
    expect(await count('type=SALARY_IN')).toBe(1);
    expect(await count('type=SALARY_IN&direction=OUT')).toBe(0);
    expect(await count(`walletId=${ids.rent}`)).toBe(1);
    expect(await count(`beneficiaryId=${ids.mum}`)).toBe(1);
    expect(await count('status=SUCCESSFUL')).toBeGreaterThanOrEqual(3);
    expect(await count(`q=${refs.rent.slice(-6).toLowerCase()}`)).toBe(1);
    expect(await count(`q=${encodeURIComponent('transfer to mum')}`)).toBe(1);
    expect(await count(`from=${today}&to=${today}`)).toBe(4);
    expect(await count('from=2020-01-01&to=2020-01-31')).toBe(0);
    expect(await count('limit=2')).toBe(4);
    const page = await as(ada).get('/transactions?limit=2&page=2');
    expect(page.body.data).toHaveLength(2);
    const reversed = await as(ada).get(
      '/transactions?from=2026-12-31&to=2026-01-01',
    );
    expect(reversed.status).toBe(400);
    expect(reversed.body.error.code).toBe('invalid_date_range');
    expect((await as(ada).get('/transactions?walletId=nope')).status).toBe(400);

    // Detail: the split and rule that created it, and the transfer
    const detail = await as(ada).get(`/transactions/${refs.transfer}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      reference: refs.transfer,
      type: 'BENEFICIARY_TRANSFER',
      split: { trigger: 'AUTO', ruleName: 'Mum monthly' },
      transfer: {
        bankName: expect.any(String),
        accountNumberMasked: expect.stringMatching(/7503$/),
      },
      failureReason: null,
    });
    if (detail.body.data.status !== 'SUCCESSFUL') {
      expect(detail.body.data.nextStep).toEqual(expect.any(String));
      expect(detail.body.data.receiptAvailable).toBe(false);
      const early = await as(ada).get(`/transactions/${refs.transfer}/receipt`);
      expect(early.status).toBe(422);
      expect(early.body.error.code).toBe('receipt_unavailable');
    }
    const salary = await as(ada).get(`/transactions/${refs.salary}`);
    expect(salary.body.data).toMatchObject({
      direction: 'IN',
      amount: n(SALARY),
      salary: { payCycle: expect.stringMatching(/^\d{4}-\d{2}$/) },
      receiptAvailable: true,
    });
  }, 300_000);

  it("another user's transaction, receipt or wallet statement is 404", async () => {
    for (const url of [
      `/transactions/${refs.rent}`,
      `/transactions/${refs.rent}/receipt`,
      `/transactions/${refs.rent}/receipt?format=pdf`,
      `/statements?from=${today}&to=${today}&walletId=${ids.rent}`,
    ]) {
      const res = await as(bayo).get(url);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    }
    const mine = await as(bayo).get('/transactions');
    expect(mine.body.meta.total).toBe(0);
    expect((await as(ada).get('/transactions/PS20990101AAAAAAAA')).status).toBe(
      404,
    );
  });

  it('receipts: JSON and PDF for a successful wallet allocation', async () => {
    const json = await as(ada).get(`/transactions/${refs.rent}/receipt`);
    expect(json.status).toBe(200);
    expect(json.body.data).toMatchObject({
      reference: refs.rent,
      title: 'Wallet allocation receipt',
      amount: n(RENT),
      fee: 0,
      total: n(RENT),
      from: { name: 'Ada Test' },
      to: { name: 'Rent', detail: 'PaySplit wallet' },
      completedAtLocal: expect.stringMatching(/WAT$/),
    });
    const pdf = await as(ada)
      .get(`/transactions/${refs.rent}/receipt?format=pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(refs.rent);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('dashboard and statements match the ledger while the transfer is in flight', async () => {
    const d = await expectDashboardMatchesLedger();
    expect(d.recentTransactions.length).toBe(4);
    expect(d.recentExecutions[0]).toMatchObject({ trigger: 'AUTO' });
    expect(d.wallets.map((w: { name: string }) => w.name)).toEqual([
      'Rent',
      'Savings',
    ]);
    expect(
      d.setup.steps.find((s: { key: string }) => s.key === 'ACTIVATE_RULE')
        .done,
    ).toBe(true);
    expect(d.nextExpectedSplitDate).toEqual(d.nextExpectedSalaryDate);

    await expectStatementReconciles();
    const rent = await expectStatementReconciles(ids.rent);
    expect(rent.account).toBe('Wallet: Rent');
    expect(rent.lines).toHaveLength(1);
    expect(rent.lines[0]).toMatchObject({
      reference: refs.rent,
      amount: n(RENT),
    });

    const csv = await as(ada).get(
      `/statements?from=${today}&to=${today}&format=csv`,
    );
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const rows = (csv.text as string).trim().split('\r\n');
    expect(rows).toContain(
      'Date,Reference,Kind,Description,Debit,Credit,Balance',
    );
    const l = await ledger();
    const closing = rows.at(-1)!;
    expect(closing).toBe(
      `Closing balance,${(l.salary / 100n).toString()}.${(l.salary % 100n).toString().padStart(2, '0')}`,
    );

    const range = await as(ada).get(
      '/statements?from=2026-01-01&to=2027-06-01',
    );
    expect(range.status).toBe(400);
    expect((await as(ada).get('/statements?from=2026-12-01')).status).toBe(400);
  });

  it(
    'once the bank confirms: receipt email sent, split summary not (turned off), dashboard counts the transfer',
    async () => {
      const transfers = app.get(TransfersService);
      await waitFor(
        async () => {
          const open = await prisma.transfer.findMany({
            where: { userId: ada.id, status: { in: ['QUEUED', 'SUBMITTED'] } },
          });
          await tick(); // runs queued transfer jobs
          for (const t of open)
            if (t.status === 'SUBMITTED') await transfers.reconcile(t.id);
          return open.length === 0;
        },
        SETTLE_MS,
        5_000,
      );
      ada.token = await signIn('ada');
      const t = await prisma.transfer.findFirstOrThrow({
        where: { userId: ada.id },
      });
      expect(t.status).toBe('SUCCEEDED');

      const receipt = await as(ada).get(
        `/transactions/${refs.transfer}/receipt`,
      );
      expect(receipt.status).toBe(200);
      expect(receipt.body.data).toMatchObject({
        title: 'Transfer receipt',
        amount: n(MUM),
        fee: n(t.fee ?? 0n),
        total: n(MUM + (t.fee ?? 0n)),
        to: { name: 'Mum', detail: expect.stringMatching(/7503$/) },
      });
      const detail = await as(ada).get(`/transactions/${refs.transfer}`);
      expect(detail.body.data).toMatchObject({
        status: 'SUCCESSFUL',
        nextStep: null,
      });

      const d = await expectDashboardMatchesLedger();
      expect(d.thisMonth.toBeneficiaries).toBe(n(MUM));
      expect(d.balances.inTransit).toBe(0);
      await expectStatementReconciles();
      // The fee is its own transaction.
      expect(
        (await as(ada).get('/transactions?type=FEE')).body.meta.total,
      ).toBe(t.fee && t.fee > 0n ? 1 : 0);

      const sent = await prisma.notification.findMany({
        where: { userId: ada.id },
        select: { type: true },
      });
      const kinds = sent.map((s) => s.type);
      expect(kinds).toContain('TRANSFER_RECEIPT');
      expect(kinds).not.toContain('SPLIT_SUMMARY');
    },
    SETTLE_MS + 60_000,
  );
  it('moves money from a wallet back to the salary balance, once per key', async () => {
    const before = await ledger();
    const tooMuch = await as(ada)
      .post(`/wallets/${ids.rent}/move-to-salary`, { amount: n(RENT + 1n) })
      .set('Idempotency-Key', randomUUID());
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error).toMatchObject({
      code: 'insufficient_funds',
      details: { available: n(before.rent) },
    });

    const key = randomUUID();
    const move = () =>
      as(ada)
        .post(`/wallets/${ids.rent}/move-to-salary`, {
          amount: 5_000,
          note: 'School fees',
        })
        .set('Idempotency-Key', key);
    const first = await move();
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      amount: 5_000,
      walletBalance: n(before.rent - 5_000n),
      salaryBalance: n(before.salary + 5_000n),
    });
    const again = await move();
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.reference).toBe(first.body.data.reference);

    const after = await ledger();
    expect(after.rent).toBe(before.rent - 5_000n);
    expect(after.salary).toBe(before.salary + 5_000n);
    const list = await as(ada).get('/transactions?type=WALLET_TO_SALARY');
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0]).toMatchObject({
      description: 'School fees',
      status: 'SUCCESSFUL',
    });
    const dash = await as(ada).get('/dashboard');
    expect(dash.body.data.thisMonth.fromWallets).toBe(5_000);
    await expectStatementReconciles(ids.rent);
  });
  it('salary partition, onboarding and creating a rule already active', async () => {
    // No declared salary: the baseline is the last salary received.
    const sum = await as(ada).get('/split-rules/summary');
    expect(sum.status).toBe(200);
    const p = sum.body.data;
    expect(p).toMatchObject({
      basis: 'LAST_SALARY',
      baseline: n(SALARY),
      toWallets: n(RENT + SAVINGS),
      toBeneficiaries: n(MUM),
      activeRules: 3,
    });
    expect(p.totalAllocated).toBe(
      p.toWallets + p.toBeneficiaries + p.estimatedFees,
    );
    expect(p.remainder).toBe(p.baseline - p.totalAllocated);
    expect(p.percentLeft).toBe(100 - p.percentAllocated);
    expect(p.rules).toHaveLength(3);
    const dash = await as(ada).get('/dashboard');
    expect(dash.body.data.salaryPartition).toEqual(p);
    expect(dash.body.data.walletSummary).toMatchObject({
      activeWallets: 2,
      targetWallets: 0,
    });

    // A declared salary becomes the baseline.
    await as(ada).patch('/me/salary-income', {
      employerName: 'Acme Ltd',
      monthlySalaryAmount: 1_000_000,
      expectedSalaryDay: 25,
    });
    const declared = (await as(ada).get('/split-rules/summary')).body.data;
    expect(declared).toMatchObject({
      basis: 'DECLARED_SALARY',
      baseline: 1_000_000,
    });
    // Rent is 10%: rounded down, never more than the rule asks.
    expect(
      declared.rules.find(
        (r: { ruleName: string }) => r.ruleName === 'Rent 10%',
      ).amount,
    ).toBe(100_000);

    const onboarding = await as(ada).get('/me/onboarding');
    expect(onboarding.status).toBe(200);
    expect(onboarding.body.data).toMatchObject({
      percent: 100,
      complete: true,
      nextStep: null,
    });

    const w = await as(ada).post('/wallets', {
      name: 'Trip',
      category: 'TRAVEL',
      accentColor: '#1fa463',
    });
    expect(w.status).toBe(201);
    expect(w.body.data.accentColor).toBe('#1FA463');
    const rule = {
      name: 'Trip fund',
      destinationType: 'WALLET',
      destinationId: w.body.data.id,
      method: 'FIXED',
      fixedAmount: 1_000,
      priority: 9,
      activate: true,
    };
    const unconfirmed = await as(ada).post('/split-rules', rule);
    expect(unconfirmed.status).toBe(400);
    const created = await as(ada).post('/split-rules', {
      ...rule,
      confirm: true,
    });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('ACTIVE');
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: created.body.data.id, action: 'split_rule.activated' },
    });
    expect(audit).not.toBeNull();

    // Beneficiary: total allocated, transfer history with flow and search.
    const list = await as(ada).get('/beneficiaries');
    const mum = list.body.data.find((b: { id: string }) => b.id === ids.mum);
    expect(mum.totalAllocated).toBe(n(MUM));
    expect(mum.nextSplitDate).toEqual(expect.any(String));
    const sent = await as(ada).get(
      `/beneficiaries/${ids.mum}/transfers?flow=moneyOut`,
    );
    expect(sent.status).toBe(200);
    expect(sent.body.meta.total).toBe(1);
    const ref = sent.body.data[0].reference;
    const found = await as(ada).get(
      `/beneficiaries/${ids.mum}/transfers?q=${ref}`,
    );
    expect(
      found.body.data.map((t: { reference: string }) => t.reference),
    ).toEqual([ref]);
    const returned = await as(ada).get(
      `/beneficiaries/${ids.mum}/transfers?flow=moneyIn`,
    );
    expect(returned.body.meta.total).toBe(0);

    // History tabs.
    const wallets = await as(ada).get('/transactions?group=wallets');
    expect(
      wallets.body.data.every((t: { type: string }) =>
        ['WALLET_ALLOCATION', 'WALLET_TO_SALARY'].includes(t.type),
      ),
    ).toBe(true);
    const transfers = await as(ada).get('/transactions?group=transfers');
    expect(transfers.body.meta.total).toBeGreaterThanOrEqual(1);
    expect(
      transfers.body.data.every((t: { type: string }) =>
        ['BENEFICIARY_TRANSFER', 'FEE', 'REVERSAL'].includes(t.type),
      ),
    ).toBe(true);
    const activity = await as(ada).get(
      `/wallets/${ids.rent}/activity?flow=moneyOut`,
    );
    expect(activity.body.data.map((t: { type: string }) => t.type)).toEqual([
      'WALLET_TO_SALARY',
    ]);

    // Analytics cards and cash flow agree with the ledger figures.
    const summary = await as(ada).get('/analytics/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.data).toMatchObject({
      inflow: { amount: n(SALARY), payments: 1, settledPercent: 100 },
      distributed: { amount: n(RENT + SAVINGS + MUM) },
      ruleExecution: {
        settled: 3,
        held: 0,
        skipped: 0,
        successPercent: 100,
      },
      targetAttainment: { activeRules: 4, met: 3, percent: 75 },
    });
    expect(summary.body.data.distributed.ratioPercent).toBe(
      Number(((RENT + SAVINGS + MUM) * 100n) / SALARY),
    );
    const flow = await as(ada).get('/analytics/cash-flow');
    expect(flow.status).toBe(200);
    expect(flow.body.data.points).toHaveLength(6);
    expect(flow.body.data.totals).toMatchObject({
      salaryReceived: n(SALARY),
      toWallets: n(RENT + SAVINGS),
      toBeneficiaries: n(MUM),
    });
    // A new user has no earlier period to compare with.
    expect(flow.body.data.change.salaryReceived).toBeNull();
  });
});
