import { startOfLagosMonth } from '../common/lagos-time.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Kobo each rule actually allocated this calendar month (Africa/Lagos):
 * successful allocations only, so a transfer still with the bank is not
 * counted as allocated yet.
 */
export async function allocatedThisMonth(
  prisma: PrismaService,
  ruleIds: string[],
  now = new Date(),
): Promise<Map<string, bigint>> {
  if (!ruleIds.length) return new Map();
  const rows = await prisma.splitAllocation.groupBy({
    by: ['ruleId'],
    where: {
      ruleId: { in: ruleIds },
      status: 'SUCCESSFUL',
      createdAt: { gte: startOfLagosMonth(now) },
    },
    _sum: { allocatedAmount: true },
  });
  return new Map(rows.map((r) => [r.ruleId, r._sum.allocatedAmount ?? 0n]));
}
