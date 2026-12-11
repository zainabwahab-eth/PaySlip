import type { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Deletes throwaway e2e users and everything they own, including ledger
 * history. The ledger is append-only; this sets the documented session flag
 * that lets the append-only trigger allow deletes, inside one transaction.
 */
export async function deleteTestUsers(
  prisma: PrismaService,
  emailFragment: string,
): Promise<void> {
  const users = await prisma.user.findMany({
    where: { email: { contains: emailFragment } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (!ids.length) return;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('paysplit.allow_ledger_delete', 'on', true)`;
      const accounts = await tx.salaryAccount.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      const payments = await tx.salaryPayment.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      const txns = await tx.transaction.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      const ledger = await tx.ledgerAccount.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      const executions = await tx.splitExecution.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      const transfers = await tx.transfer.findMany({
        where: { userId: { in: ids } },
        select: { id: true },
      });
      await tx.transferAttempt.deleteMany({
        where: { transferId: { in: transfers.map((t) => t.id) } },
      });
      await tx.transfer.deleteMany({ where: { userId: { in: ids } } });
      await tx.splitAllocation.deleteMany({
        where: { executionId: { in: executions.map((e) => e.id) } },
      });
      await tx.splitExecution.deleteMany({ where: { userId: { in: ids } } });
      const postings = await tx.posting.findMany({
        where: { transactionId: { in: txns.map((t) => t.id) } },
        select: { id: true },
      });
      await tx.ledgerEntry.deleteMany({
        where: { postingId: { in: postings.map((p) => p.id) } },
      });
      await tx.posting.deleteMany({
        where: { id: { in: postings.map((p) => p.id) } },
      });
      const payinRuns = await tx.adminPayinRun.findMany({
        where: { OR: [{ userId: { in: ids } }, { adminId: { in: ids } }] },
        select: { id: true },
      });
      await tx.adminPayinRun.deleteMany({
        where: { id: { in: payinRuns.map((r) => r.id) } },
      });
      await tx.salaryPayment.deleteMany({ where: { userId: { in: ids } } });
      await tx.transaction.deleteMany({ where: { userId: { in: ids } } });
      await tx.ledgerAccount.deleteMany({
        where: { id: { in: ledger.map((l) => l.id) } },
      });
      await tx.splitRule.deleteMany({ where: { userId: { in: ids } } });
      await tx.wallet.deleteMany({ where: { userId: { in: ids } } });
      await tx.beneficiary.deleteMany({ where: { userId: { in: ids } } });
      await tx.job.deleteMany({
        where: {
          uniqueKey: {
            in: [
              ...payments.map((p) => `process_salary:${p.id}`),
              ...transfers.map((t) => `transfer:${t.id}`),
            ],
          },
        },
      });
      await tx.idempotencyRecord.deleteMany({ where: { userId: { in: ids } } });
      await tx.notification.deleteMany({ where: { userId: { in: ids } } });
      await tx.auditLog.deleteMany({
        where: {
          OR: [
            { actorId: { in: ids } },
            {
              targetId: {
                in: [
                  ...accounts.map((a) => a.id),
                  ...transfers.map((t) => t.id),
                  ...executions.map((e) => e.id),
                  ...payinRuns.map((r) => r.id),
                  ...ids,
                ],
              },
            },
          ],
        },
      });
      await tx.user.deleteMany({ where: { id: { in: ids } } });
      // The shared clearing account lost the test entries: re-derive its cached balance.
      await tx.$executeRaw`
      UPDATE "LedgerAccount" la
      SET balance = COALESCE((SELECT SUM(e.amount) FROM "LedgerEntry" e WHERE e."ledgerAccountId" = la.id), 0)
      WHERE la.type = 'PROVIDER_CLEARING'`;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}
