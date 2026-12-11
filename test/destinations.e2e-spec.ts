import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { FieldEncryptionService } from '../src/common/crypto/field-encryption.js';
import { LedgerService } from '../src/ledger/ledger.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { TransactionsService } from '../src/transactions/transactions.service.js';
import { setupApp } from '../src/setup-app.js';
import { deleteTestUsers } from './helpers.js';

/**
 * Wallets, beneficiaries and split rules against the real database and the
 * real HePaid sandbox (bank list and name enquiry; only Sterling 232 /
 * 0068687503 resolves there).
 */
const RUN = randomBytes(4).toString('hex');
const TAG = `e2e-${RUN}-`;
const email = (label: string) => `delivered+${TAG}${label}@resend.dev`;
const SANDBOX_BANK = '232';
const SANDBOX_ACCOUNT = '0068687503';

describe('Wallets, beneficiaries and split rules (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let ada = { id: '', token: '' };
  let bayo = { id: '', token: '' };
  let ip = 0;

  const server = () => app.getHttpServer();
  /** A fresh client address per call, so per-IP throttles never interfere. */
  const nextIp = () => `10.44.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;
  const as = (who: { token: string }) => ({
    get: (url: string) =>
      request(server())
        .get(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp()),
    post: (url: string, body: object = {}) =>
      request(server())
        .post(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp())
        .send(body),
    patch: (url: string, body: object) =>
      request(server())
        .patch(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp())
        .send(body),
    delete: (url: string) =>
      request(server())
        .delete(`/api/v1${url}`)
        .set('Authorization', `Bearer ${who.token}`)
        .set('X-Forwarded-For', nextIp()),
  });

  async function makeUser(label: string, firstName: string) {
    const user = await prisma.user.create({
      data: {
        firstName,
        lastName: 'Test',
        email: email(label),
        passwordHash: await hashPassword('Str0ngPass'),
        emailVerifiedAt: new Date(),
        country: 'NG',
      },
    });
    const signin = await request(server())
      .post('/api/v1/auth/signin')
      .set('X-Forwarded-For', nextIp())
      .send({ email: email(label), password: 'Str0ngPass' });
    expect(signin.status).toBe(200);
    return { id: user.id, token: signin.body.data.accessToken as string };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    ada = await makeUser('ada', 'Ada');
    bayo = await makeUser('bayo', 'Bayo');
  });

  afterAll(async () => {
    await deleteTestUsers(prisma, TAG);
    await app.close();
  });

  // ---------------------------------------------------------------- wallets

  let tripId = '';

  it('creates a wallet at zero with its own ledger account, lists and updates it', async () => {
    const res = await as(ada).post('/wallets', {
      name: '  Dec   Trip Fund ',
      category: 'TRAVEL',
      targetAmount: 150_000_000,
      description: 'Flights',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Dec Trip Fund',
      category: 'TRAVEL',
      balance: 0,
      currency: 'NGN',
      targetAmount: 150_000_000,
      targetProgressPercent: 0,
      targetRemaining: 150_000_000,
      linkedRule: null,
      status: 'ACTIVE',
    });
    tripId = res.body.data.id;
    const account = await prisma.ledgerAccount.findUnique({
      where: { walletId: tripId },
    });
    expect(account).toMatchObject({
      type: 'USER_WALLET',
      userId: ada.id,
      balance: 0n,
    });

    const list = await as(ada).get('/wallets');
    expect(list.status).toBe(200);
    expect(list.body.meta).toEqual({ page: 1, limit: 20, total: 1 });
    expect(list.body.data[0].id).toBe(tripId);

    const upd = await as(ada).patch(`/wallets/${tripId}`, {
      targetAmount: null,
      name: 'Trip',
    });
    expect(upd.status).toBe(200);
    expect(upd.body.data).toMatchObject({
      name: 'Trip',
      targetAmount: null,
      targetProgressPercent: null,
    });
  });

  it('rejects invalid wallet input', async () => {
    for (const body of [
      { name: 'X', category: 'CARS' },
      { name: '', category: 'SAVINGS' },
      { name: 'X', category: 'SAVINGS', targetAmount: 0 },
      { name: 'X', category: 'SAVINGS', targetAmount: 12.5 },
      { name: 'X', category: 'SAVINGS', balance: 100 },
    ]) {
      const res = await as(ada).post('/wallets', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('validation_failed');
    }
  });

  it("user B cannot see, change or archive user A's wallet (404)", async () => {
    expect((await as(bayo).get(`/wallets/${tripId}`)).status).toBe(404);
    expect(
      (await as(bayo).patch(`/wallets/${tripId}`, { name: 'Mine' })).status,
    ).toBe(404);
    expect((await as(bayo).delete(`/wallets/${tripId}`)).status).toBe(404);
    expect((await as(bayo).get('/wallets')).body.data).toEqual([]);
    const rule = await as(bayo).post('/split-rules', {
      name: 'Steal',
      destinationType: 'WALLET',
      destinationId: tripId,
      method: 'FIXED',
      fixedAmount: 100_00,
      priority: 1,
    });
    expect(rule.status).toBe(404);
  });

  it('a wallet holding money cannot be archived; its detail shows totals and activity', async () => {
    // Put ₦5,000 in the wallet through the real ledger (as the split engine will).
    const ledger = app.get(LedgerService);
    const transactions = app.get(TransactionsService);
    await prisma.$transaction(async (tx) => {
      const clearing = await ledger.providerClearing(tx);
      const salary = await ledger.userSalary(tx, ada.id);
      const wallet = await ledger.userWallet(tx, ada.id, tripId);
      const salaryIn = await transactions.create(tx, {
        userId: ada.id,
        type: 'SALARY_IN',
        status: 'SUCCESSFUL',
        amount: 500_000n,
      });
      await ledger.post(tx, {
        kind: 'SALARY_IN',
        transactionId: salaryIn.id,
        entries: [
          { accountId: clearing.id, amount: -500_000n },
          { accountId: salary.id, amount: 500_000n },
        ],
      });
      const alloc = await transactions.create(tx, {
        userId: ada.id,
        type: 'WALLET_ALLOCATION',
        status: 'SUCCESSFUL',
        amount: 500_000n,
        description: 'Split from salary',
        sourceType: 'SALARY_ACCOUNT',
        destinationType: 'WALLET',
        destinationId: tripId,
      });
      await ledger.post(tx, {
        kind: 'WALLET_ALLOCATION',
        transactionId: alloc.id,
        entries: [
          { accountId: salary.id, amount: -500_000n },
          { accountId: wallet.id, amount: 500_000n },
        ],
      });
    });

    const detail = await as(ada).get(`/wallets/${tripId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      balance: 500_000,
      totalAllocated: 500_000,
      totalMovedToSalary: 0,
      pendingAmount: 0,
    });
    expect(detail.body.data.recentActivity).toHaveLength(1);
    expect(detail.body.data.recentActivity[0]).toMatchObject({
      type: 'WALLET_ALLOCATION',
      direction: 'IN',
      amount: 500_000,
    });

    const archive = await as(ada).delete(`/wallets/${tripId}`);
    expect(archive.status).toBe(409);
    expect(archive.body.error).toMatchObject({
      code: 'wallet_not_empty',
      details: { balance: 500_000 },
    });
  });

  // ---------------------------------------------------------------- banks and beneficiaries

  it('lists banks from HePaid and resolves the sandbox account', async () => {
    const banks = await as(ada).get('/banks');
    expect(banks.status).toBe(200);
    expect(banks.body.data.length).toBeGreaterThan(50);
    expect(
      banks.body.data.find((b: { code: string }) => b.code === SANDBOX_BANK),
    ).toBeTruthy();

    const ok = await as(ada).post('/beneficiaries/resolve', {
      bankCode: SANDBOX_BANK,
      accountNumber: SANDBOX_ACCOUNT,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({
      bankCode: '232',
      accountNumber: SANDBOX_ACCOUNT,
      bankName: expect.any(String),
    });
    expect(ok.body.data.accountName.length).toBeGreaterThan(3);
  });

  it('refuses accounts that do not resolve, unknown banks and malformed numbers', async () => {
    const none = await as(ada).post('/beneficiaries/resolve', {
      bankCode: '058',
      accountNumber: '0123456789',
    });
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('account_not_resolved');

    const bank = await as(ada).post('/beneficiaries/resolve', {
      bankCode: '999',
      accountNumber: SANDBOX_ACCOUNT,
    });
    expect(bank.status).toBe(422);
    expect(bank.body.error.code).toBe('bank_not_supported');

    const short = await as(ada).post('/beneficiaries/resolve', {
      bankCode: SANDBOX_BANK,
      accountNumber: '123',
    });
    expect(short.status).toBe(400);

    const create = await as(ada).post('/beneficiaries', {
      name: 'Nobody',
      category: 'OTHER',
      bankCode: '058',
      accountNumber: '0123456789',
    });
    expect(create.status).toBe(422);
    expect(create.body.error.code).toBe('account_not_resolved');
    expect(await prisma.beneficiary.count({ where: { userId: ada.id } })).toBe(
      0,
    );
  });

  let mumId = '';
  let auntId = '';

  it('adds beneficiaries only after real resolution; the number is encrypted and masked', async () => {
    const res = await as(ada).post('/beneficiaries', {
      name: 'Mum',
      category: 'FAMILY',
      bankCode: SANDBOX_BANK,
      accountNumber: '006-868-7503',
      narration: 'Monthly support',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Mum',
      bankCode: '232',
      accountNumberMasked: '******7503',
      narration: 'Monthly support',
      linkedRule: null,
    });
    expect(JSON.stringify(res.body)).not.toContain(SANDBOX_ACCOUNT);
    mumId = res.body.data.id;

    const row = await prisma.beneficiary.findUniqueOrThrow({
      where: { id: mumId },
    });
    expect(row.accountNumberEncrypted).not.toContain(SANDBOX_ACCOUNT);
    expect(
      app.get(FieldEncryptionService).decrypt(row.accountNumberEncrypted),
    ).toBe(SANDBOX_ACCOUNT);

    // Several beneficiaries may share one account (the sandbox has only one).
    const aunt = await as(ada).post('/beneficiaries', {
      name: 'Aunt',
      category: 'FAMILY',
      bankCode: SANDBOX_BANK,
      accountNumber: SANDBOX_ACCOUNT,
    });
    expect(aunt.status).toBe(201);
    auntId = aunt.body.data.id;

    const list = await as(ada).get('/beneficiaries');
    expect(list.body.data.map((b: { name: string }) => b.name)).toEqual([
      'Aunt',
      'Mum',
    ]);
    expect((await as(bayo).get(`/beneficiaries/${mumId}`)).status).toBe(404);

    const detail = await as(ada).get(`/beneficiaries/${mumId}`);
    expect(detail.body.data).toMatchObject({
      totalSent: 0,
      recentTransfers: [],
    });
  });

  it('re-checks changed bank details with the bank; plain fields change directly', async () => {
    const bad = await as(ada).patch(`/beneficiaries/${mumId}`, {
      bankCode: '058',
      accountNumber: '0123456789',
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('account_not_resolved');

    const half = await as(ada).patch(`/beneficiaries/${mumId}`, {
      accountNumber: SANDBOX_ACCOUNT,
    });
    expect(half.status).toBe(400);

    const ok = await as(ada).patch(`/beneficiaries/${mumId}`, {
      name: 'Mummy',
      narration: null,
      bankCode: SANDBOX_BANK,
      accountNumber: SANDBOX_ACCOUNT,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({
      name: 'Mummy',
      narration: null,
      accountNumberMasked: '******7503',
    });
  });

  // ---------------------------------------------------------------- split rules

  let mumRuleId = '';
  let tripRuleId = '';

  it('creates draft rules, one per destination, with validated allocation values', async () => {
    const mum = await as(ada).post('/split-rules', {
      name: 'Mum monthly',
      destinationType: 'BENEFICIARY',
      destinationId: mumId,
      method: 'FIXED',
      fixedAmount: 10_000_000,
      priority: 1,
    });
    expect(mum.status).toBe(201);
    expect(mum.body.data).toMatchObject({
      status: 'DRAFT',
      method: 'FIXED',
      fixedAmount: 10_000_000,
      percentageBps: null,
      priority: 1,
      willRun: false,
      blockers: ['draft', 'kyc_required'],
      destination: {
        type: 'BENEFICIARY',
        id: mumId,
        name: 'Mummy',
        accountNumberMasked: '******7503',
        removed: false,
      },
    });
    mumRuleId = mum.body.data.id;

    const again = await as(ada).post('/split-rules', {
      name: 'Mum again',
      destinationType: 'BENEFICIARY',
      destinationId: mumId,
      method: 'PERCENTAGE',
      percentageBps: 1000,
      priority: 2,
    });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({
      code: 'rule_exists_for_destination',
      details: { ruleId: mumRuleId },
    });

    const trip = await as(ada).post('/split-rules', {
      name: 'Trip 10%',
      destinationType: 'WALLET',
      destinationId: tripId,
      method: 'PERCENTAGE',
      percentageBps: 1000,
      priority: 1,
    });
    expect(trip.status).toBe(201);
    tripRuleId = trip.body.data.id;

    for (const body of [
      { method: 'FIXED', percentageBps: 1000 },
      { method: 'FIXED', fixedAmount: 100_00, percentageBps: 1000 },
      { method: 'PERCENTAGE', percentageBps: 0 },
      { method: 'PERCENTAGE', percentageBps: 10_001 },
      { method: 'FIXED', fixedAmount: 50 },
      { method: 'FIXED', fixedAmount: 100_00, priority: 11 },
    ]) {
      const res = await as(ada).post('/split-rules', {
        name: 'Bad',
        destinationType: 'BENEFICIARY',
        destinationId: auntId,
        priority: 3,
        ...body,
      });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }

    // Wallet and destination views show the linked rule.
    expect(
      (await as(ada).get(`/wallets/${tripId}`)).body.data.linkedRule,
    ).toMatchObject({ id: tripRuleId, percentageBps: 1000 });
    expect(
      (await as(ada).get(`/beneficiaries/${mumId}`)).body.data.linkedRule,
    ).toMatchObject({ id: mumRuleId });
  });

  it('activation is blocked below TIER_2, needs explicit confirmation, and is allowed at TIER_2', async () => {
    const blocked = await as(ada).post(`/split-rules/${mumRuleId}/activate`, {
      confirm: true,
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('kyc_required');

    await prisma.user.update({
      where: { id: ada.id },
      data: { tier: 'TIER_2', kycStatus: 'APPROVED' },
    });

    const noConfirm = await as(ada).post(
      `/split-rules/${mumRuleId}/activate`,
      {},
    );
    expect(noConfirm.status).toBe(400);
    const falseConfirm = await as(ada).post(
      `/split-rules/${mumRuleId}/activate`,
      { confirm: false },
    );
    expect(falseConfirm.status).toBe(400);

    const ok = await as(ada).post(`/split-rules/${mumRuleId}/activate`, {
      confirm: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({
      status: 'ACTIVE',
      willRun: true,
      blockers: [],
    });
    expect(ok.body.data.activatedAt).toBeTruthy();

    const repeat = await as(ada).post(`/split-rules/${mumRuleId}/activate`, {
      confirm: true,
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body.data.status).toBe('ACTIVE');

    const audits = await prisma.auditLog.findMany({
      where: { targetId: mumRuleId, action: 'split_rule.activated' },
    });
    expect(audits).toHaveLength(1);
  });

  it('pauses and resumes, filters by status and lists in execution order', async () => {
    const pause = await as(ada).post(`/split-rules/${mumRuleId}/pause`);
    expect(pause.body.data).toMatchObject({
      status: 'PAUSED',
      willRun: false,
      blockers: ['paused'],
    });
    const resumeDraft = await as(ada).post(`/split-rules/${tripRuleId}/resume`);
    expect(resumeDraft.status).toBe(409);
    expect(resumeDraft.body.error.code).toBe('rule_state_invalid');

    expect(
      (await as(ada).get('/split-rules?status=paused')).body.data.map(
        (r: { id: string }) => r.id,
      ),
    ).toEqual([mumRuleId]);
    expect(
      (await as(ada).get('/split-rules?status=draft')).body.data.map(
        (r: { id: string }) => r.id,
      ),
    ).toEqual([tripRuleId]);
    expect((await as(ada).get('/split-rules?status=active')).body.data).toEqual(
      [],
    );

    const resume = await as(ada).post(`/split-rules/${mumRuleId}/resume`);
    expect(resume.body.data.status).toBe('ACTIVE');

    // Same priority: the earlier rule (Mum) comes first. Then a P0-ish move.
    let all = await as(ada).get('/split-rules');
    expect(all.body.data.map((r: { id: string }) => r.id)).toEqual([
      mumRuleId,
      tripRuleId,
    ]);
    await as(ada).patch(`/split-rules/${mumRuleId}`, {
      priority: 5,
      confirm: true,
    });
    all = await as(ada).get('/split-rules');
    expect(all.body.data.map((r: { id: string }) => r.id)).toEqual([
      tripRuleId,
      mumRuleId,
    ]);
    expect((await as(bayo).get(`/split-rules/${mumRuleId}`)).status).toBe(404);
  });

  it('editing an active rule’s allocation needs confirm; the destination cannot change', async () => {
    const noConfirm = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      fixedAmount: 12_000_000,
    });
    expect(noConfirm.status).toBe(422);
    expect(noConfirm.body.error.code).toBe('confirmation_required');

    const rename = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      name: 'Mum support',
    });
    expect(rename.status).toBe(200);

    const toPercent = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      method: 'PERCENTAGE',
      percentageBps: 1500,
      confirm: true,
    });
    expect(toPercent.status).toBe(200);
    expect(toPercent.body.data).toMatchObject({
      method: 'PERCENTAGE',
      percentageBps: 1500,
      fixedAmount: null,
      status: 'ACTIVE',
    });

    const missingValue = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      method: 'FIXED',
      confirm: true,
    });
    expect(missingValue.status).toBe(400);

    const moveDest = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      destinationId: auntId,
    });
    expect(moveDest.status).toBe(400);

    const big = await as(ada).patch(`/split-rules/${mumRuleId}`, {
      method: 'FIXED',
      fixedAmount: 200_000_000,
      confirm: true,
    });
    expect(big.body.data).toMatchObject({
      willRun: false,
      blockers: ['over_single_transfer_limit'],
    });
  });

  it('a deleted rule frees its destination for a new rule; history rows are kept', async () => {
    expect((await as(ada).delete(`/split-rules/${tripRuleId}`)).status).toBe(
      204,
    );
    expect((await as(ada).get(`/split-rules/${tripRuleId}`)).status).toBe(404);
    expect(
      await prisma.splitRule.findUnique({ where: { id: tripRuleId } }),
    ).toMatchObject({ deletedAt: expect.any(Date) });

    const again = await as(ada).post('/split-rules', {
      name: 'Trip fixed',
      destinationType: 'WALLET',
      destinationId: tripId,
      method: 'FIXED',
      fixedAmount: 2_000_000,
      priority: 2,
    });
    expect(again.status).toBe(201);
    expect(
      await prisma.auditLog.count({
        where: { targetId: tripRuleId, action: 'split_rule.deleted' },
      }),
    ).toBe(1);
  });

  it('removing a beneficiary deletes its rule and keeps it out of lists', async () => {
    expect((await as(ada).delete(`/beneficiaries/${mumId}`)).status).toBe(204);
    expect((await as(ada).get(`/beneficiaries/${mumId}`)).status).toBe(404);
    expect((await as(ada).get(`/split-rules/${mumRuleId}`)).status).toBe(404);
    expect(
      (await as(ada).get('/beneficiaries')).body.data.map(
        (b: { id: string }) => b.id,
      ),
    ).toEqual([auntId]);
    const row = await prisma.beneficiary.findUniqueOrThrow({
      where: { id: mumId },
    });
    expect(row.deletedAt).toBeTruthy();
  });

  it('archives an empty wallet and deletes its rule', async () => {
    const empty = await as(ada).post('/wallets', {
      name: 'Rent',
      category: 'RENT',
    });
    const rule = await as(ada).post('/split-rules', {
      name: 'Rent',
      destinationType: 'WALLET',
      destinationId: empty.body.data.id,
      method: 'PERCENTAGE',
      percentageBps: 2500,
      priority: 3,
    });
    expect(
      (await as(ada).delete(`/wallets/${empty.body.data.id}`)).status,
    ).toBe(204);
    expect(
      (await as(ada).get(`/split-rules/${rule.body.data.id}`)).status,
    ).toBe(404);
    expect(
      (await as(ada).get('/wallets?status=archived')).body.data.map(
        (w: { id: string }) => w.id,
      ),
    ).toEqual([empty.body.data.id]);
    // An archived wallet cannot receive a new rule.
    const late = await as(ada).post('/split-rules', {
      name: 'Late',
      destinationType: 'WALLET',
      destinationId: empty.body.data.id,
      method: 'FIXED',
      fixedAmount: 100_00,
      priority: 3,
    });
    expect(late.status).toBe(404);
  });
});
