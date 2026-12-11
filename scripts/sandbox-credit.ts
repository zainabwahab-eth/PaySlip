/**
 * Pays test money into a user's salary account (their HePaid wallet) from the
 * shared sandbox organisation balance: a real HePaid credit, the same call the
 * admin pay-in uses (Task 7). The next job tick picks it up as salary.
 *
 *   npm run sandbox:credit -- user@example.com 15000000      ₦150,000.00 (amount in kobo)
 *
 * Refuses to run unless HEPAID_BASE_URL is the test environment.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { strictSsl } from '../src/prisma/prisma.service.js';

const [email, amountArg] = process.argv.slice(2);
if (!email || !amountArg || !/^\d+$/.test(amountArg)) {
  console.error(
    'Usage: npm run sandbox:credit -- <user email> <amount in kobo>',
  );
  process.exit(1);
}
const amount = BigInt(amountArg);
if (amount < 100n || amount > 1_000_000_000n) {
  console.error(
    'Amount must be between 100 kobo and ₦10,000,000 (1000000000 kobo).',
  );
  process.exit(1);
}
const base = process.env.HEPAID_BASE_URL ?? '';
if (!base.includes('hepaid-be-dev')) {
  console.error(
    'HEPAID_BASE_URL is not the HePaid test environment; refusing.',
  );
  process.exit(1);
}
const prefix = process.env.HEPAID_REF_PREFIX!;

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: strictSsl(process.env.DATABASE_URL!),
  }),
});
try {
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
    include: { salaryAccount: true },
  });
  if (!user?.salaryAccount || user.salaryAccount.status !== 'ACTIVE') {
    throw new Error(
      'That user has no ACTIVE salary account (complete KYC first).',
    );
  }
  const reference = `${prefix}devcredit_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const res = await fetch(
    `${base}/wallets/${encodeURIComponent(user.salaryAccount.providerReference)}/credits`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.HEPAID_SECRET_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': reference,
      },
      body: JSON.stringify({
        reference,
        amount: Number(amount),
        currency: 'NGN',
        narration: 'Test salary',
      }),
    },
  );
  const body = (await res.json()) as {
    success: boolean;
    error?: { code: string; message: string };
  };
  if (!body.success)
    throw new Error(
      `HePaid refused the credit: ${body.error?.code} ${body.error?.message}`,
    );
  console.log(
    `Credited ${amount} kobo to ${user.salaryAccount.providerReference} (reference ${reference}).`,
  );
  console.log(
    'Run `npm run jobs:tick` (or wait for the scheduler) to record it as salary.',
  );
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
