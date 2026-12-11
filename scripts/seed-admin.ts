/**
 * Creates the operations admin account. There is no public admin signup.
 *
 *   ADMIN_SEED_EMAIL=ops@example.com ADMIN_SEED_PASSWORD='...' npm run seed:admin
 *   npm run seed:admin -- --reset-password    set a new password on an existing admin
 *
 * Safe to run again: an existing admin is left alone unless --reset-password
 * is given. An existing customer account with the same email is never
 * promoted.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  hashPassword,
  PASSWORD_PATTERN,
  PASSWORD_RULES,
} from '../src/auth/password.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { strictSsl } from '../src/prisma/prisma.service.js';

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function main(): Promise<void> {
  const email = required('ADMIN_SEED_EMAIL').toLowerCase();
  const password = required('ADMIN_SEED_PASSWORD');
  const resetPassword = process.argv.includes('--reset-password');
  if (!PASSWORD_PATTERN.test(password))
    throw new Error(`ADMIN_SEED_PASSWORD: ${PASSWORD_RULES}`);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: strictSsl(required('DATABASE_URL')),
    }),
  });
  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing && existing.role !== 'ADMIN') {
      throw new Error(
        'A customer account already uses this email. Pick another admin email.',
      );
    }
    if (existing && !resetPassword) {
      console.log(
        'Admin already exists; nothing changed. Use --reset-password to set a new password.',
      );
      return;
    }

    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      const admin = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { passwordHash, passwordChangedAt: new Date() },
          })
        : await tx.user.create({
            data: {
              firstName: 'PaySplit',
              lastName: 'Admin',
              email,
              passwordHash,
              role: 'ADMIN',
              emailVerifiedAt: new Date(),
            },
          });
      if (existing) {
        await tx.refreshToken.updateMany({
          where: { userId: admin.id, revokedAt: null },
          data: { revokedAt: new Date(), revokeReason: 'password_reset' },
        });
      }
      await tx.auditLog.create({
        data: {
          actorRole: 'SYSTEM',
          action: 'admin.seeded',
          targetType: 'User',
          targetId: admin.id,
          metadata: { passwordReset: Boolean(existing) },
        },
      });
    });
    console.log(existing ? 'Admin password reset.' : 'Admin created.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
