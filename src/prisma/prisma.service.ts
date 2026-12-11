import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { AppConfigService } from '../config/app-config.service.js';

/**
 * node-postgres currently treats sslmode=require as verify-full but will weaken
 * it to libpq semantics (no certificate check) in its next major version.
 * Pin the strict behaviour explicitly so an upgrade cannot silently downgrade it.
 */
export function strictSsl(url: string): string {
  return url.replace(
    /([?&])sslmode=(prefer|require|verify-ca)\b/,
    '$1sslmode=verify-full',
  );
}

/**
 * Prisma client over the node-postgres driver adapter. The connection is
 * opened lazily on the first query, so tooling such as the OpenAPI export can
 * boot the app without a database.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: strictSsl(config.get('DATABASE_URL')),
        // Cloud Run runs a single small instance; keep the pool modest.
        max: 5,
      }),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
