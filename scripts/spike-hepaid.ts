/**
 * HePaid sandbox spike. Confirms how the provider behaves in test mode.
 * Findings are recorded in docs/provider-notes.md.
 *
 *   npm run spike:hepaid            read-only checks (product, balances, banks, name enquiry)
 *   npm run spike:hepaid -- --write also creates a wallet, credits it, transfers out of it
 *
 * The test key is shared with other teams: every reference and Idempotency-Key
 * starts with HEPAID_REF_PREFIX, and records are only ever looked up by our own
 * reference, never through list-all endpoints.
 */
import 'dotenv/config';

const BASE = required('HEPAID_BASE_URL');
const KEY = required('HEPAID_SECRET_KEY');
const PREFIX = required('HEPAID_REF_PREFIX');
const WRITE = process.argv.includes('--write');

/** Sandbox account that name enquiry resolves (Monnify sandbox, Sterling bank). */
const TEST_RECIPIENT = { bankCode: '232', accountNumber: '0068687503' };
const TEST_BVN = '22222222222';
const TEST_NIN = '70123456789';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

interface Envelope<T> {
  success: boolean;
  data: T;
  error: { code: string; message: string } | null;
}

async function call<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<{ status: number; replayed: boolean; body: Envelope<T> }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return {
    status: res.status,
    replayed: res.headers.get('idempotent-replayed') === 'true',
    body: (await res.json()) as Envelope<T>,
  };
}

function log(title: string, value: unknown): void {
  console.log(`\n### ${title}\n${JSON.stringify(value, null, 2)}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readOnlyChecks(): Promise<void> {
  log('GET /product', (await call('GET', '/product')).body);
  log('GET /balances', (await call('GET', '/balances')).body);

  const banks = await call<{ code: string; name: string }[]>('GET', '/banks');
  log('GET /banks (summary)', {
    success: banks.body.success,
    count: banks.body.data?.length,
    sample: banks.body.data?.filter((b) =>
      ['035', '058', '232'].includes(b.code),
    ),
  });

  const q = new URLSearchParams({ ...TEST_RECIPIENT, currency: 'NGN' });
  log(
    'GET /banks/resolve (sandbox account)',
    (await call('GET', `/banks/resolve?${q}`)).body,
  );
  const bad = new URLSearchParams({
    bankCode: '058',
    accountNumber: '0123456789',
    currency: 'NGN',
  });
  log(
    'GET /banks/resolve (unknown account)',
    (await call('GET', `/banks/resolve?${bad}`)).body,
  );
}

async function writeChecks(): Promise<void> {
  const run = `spike_${Date.now()}`;
  const walletRef = `${PREFIX}${run}_wallet_a`;

  const walletBody = (
    suffix: string,
    externalId: string,
    identity: object,
  ) => ({
    reference: `${PREFIX}${run}_wallet_${suffix}`,
    customer: {
      email: `${run}-${suffix}@example.com`,
      name: `Spike User${suffix.toUpperCase()}`,
      externalId,
      // No phone on purpose: a phone that matches a HePaid app user lets that
      // person take control of withdrawals from the wallet.
    },
    identity,
    currency: 'NGN',
  });

  const a = walletBody('a', `${PREFIX}${run}_user_a`, {
    type: 'Bvn',
    number: TEST_BVN,
  });
  const created = await call('POST', '/wallets', a, a.reference);
  log('POST /wallets (A, test BVN)', created.body);

  const replay = await call('POST', '/wallets', a, a.reference);
  log('POST /wallets (A replay, same key)', {
    status: replay.status,
    replayed: replay.replayed,
  });

  const b = walletBody('b', `${PREFIX}${run}_user_b`, {
    type: 'Bvn',
    number: TEST_BVN,
  });
  log(
    'POST /wallets (B, same BVN, other externalId)',
    (await call('POST', '/wallets', b, b.reference)).body,
  );

  const c = walletBody('c', `${PREFIX}${run}_user_c`, {
    type: 'Nin',
    number: TEST_NIN,
  });
  log(
    'POST /wallets (C, test NIN)',
    (await call('POST', '/wallets', c, c.reference)).body,
  );

  const dup = {
    ...walletBody('a2', `${PREFIX}${run}_user_a`, {
      type: 'Bvn',
      number: TEST_BVN,
    }),
  };
  log(
    'POST /wallets (A again, same externalId)',
    (await call('POST', '/wallets', dup, dup.reference)).body,
  );

  const creditRef = `${PREFIX}${run}_credit_1`;
  log(
    'POST /wallets/{ref}/credits (500000 kobo from org balance)',
    (
      await call(
        'POST',
        `/wallets/${walletRef}/credits`,
        {
          reference: creditRef,
          amount: 500_000,
          currency: 'NGN',
          narration: 'Spike salary',
        },
        creditRef,
      )
    ).body,
  );
  log(
    'GET /wallet-credits/{ref}',
    (await call('GET', `/wallet-credits/${creditRef}`)).body,
  );
  log(
    'GET /wallets/{ref}/transactions',
    (await call('GET', `/wallets/${walletRef}/transactions?page=1&pageSize=25`))
      .body,
  );

  const name = (
    await call<{ accountName: string }>(
      'GET',
      `/banks/resolve?${new URLSearchParams({ ...TEST_RECIPIENT, currency: 'NGN' })}`,
    )
  ).body.data.accountName;
  const trfRef = `${PREFIX}${run}_trf_1`;
  const transfer = {
    reference: trfRef,
    amount: 100_000,
    currency: 'NGN',
    recipient: { ...TEST_RECIPIENT, accountName: name },
    narration: 'Spike transfer',
    sourceWallet: walletRef,
  };
  log(
    'POST /transfers (sourceWallet)',
    (await call('POST', '/transfers', transfer, trfRef)).body,
  );
  const again = await call('POST', '/transfers', transfer, trfRef);
  log('POST /transfers (replay, same key)', {
    status: again.status,
    replayed: again.replayed,
  });
  log(
    'POST /transfers (same reference, new key)',
    (await call('POST', '/transfers', transfer, `${trfRef}_newkey`)).body,
  );
  log(
    'POST /transfers (more than the wallet holds)',
    (
      await call(
        'POST',
        '/transfers',
        { ...transfer, reference: `${trfRef}_over`, amount: 99_900_000 },
        `${trfRef}_over`,
      )
    ).body,
  );

  for (let i = 0; i < 12; i++) {
    const t = await call<{ status: string; completedAt: string | null }>(
      'GET',
      `/transfers/${trfRef}`,
    );
    console.log(`after ${i * 5}s: ${t.body.data.status}`);
    if (['Succeeded', 'Failed', 'Reversed'].includes(t.body.data.status)) {
      log('GET /transfers/{ref} (final)', t.body);
      break;
    }
    await sleep(5_000);
  }
  log(
    'GET /wallets/{ref} (after transfer)',
    (await call('GET', `/wallets/${walletRef}`)).body,
  );
}

await readOnlyChecks();
if (WRITE) await writeChecks();
else
  console.log(
    '\n(read-only run; pass --write to create a wallet, credit it and transfer)',
  );
