import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AdminModule } from './admin/admin.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard, RolesGuard, TierGuard } from './auth/guards.js';
import { CryptoModule } from './common/crypto/crypto.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { EnvelopeInterceptor } from './common/interceptors/envelope.interceptor.js';
import { loggerParams } from './common/logging.js';
import { AppConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { KycModule } from './kyc/kyc.module.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { SalaryAccountModule } from './salary-account/salary-account.module.js';
import { SalaryIntakeModule } from './salary-intake/salary-intake.module.js';
import { TransactionsModule } from './transactions/transactions.module.js';
import { UsersModule } from './users/users.module.js';
import { WalletsModule } from './wallets/wallets.module.js';
import { BeneficiariesModule } from './beneficiaries/beneficiaries.module.js';
import { SplitRulesModule } from './split-rules/split-rules.module.js';
import { SplitEngineModule } from './split-engine/split-engine.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { StatementsModule } from './statements/statements.module.js';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        loggerParams({ NODE_ENV: config.get('NODE_ENV', { infer: true }) }),
    }),
    // Moderate global limit; auth and KYC routes add a stricter @Throttle.
    // In-memory storage is consistent because Cloud Run runs max-instances=1.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuditModule,
    NotificationsModule,
    CryptoModule,
    ProvidersModule,
    AuthModule,
    UsersModule,
    KycModule,
    SalaryAccountModule,
    LedgerModule,
    TransactionsModule,
    JobsModule,
    SalaryIntakeModule,
    WalletsModule,
    BeneficiariesModule,
    SplitRulesModule,
    SplitEngineModule,
    DashboardModule,
    AnalyticsModule,
    StatementsModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [
    // Order matters: rate limit, then authenticate (secure by default; opt out
    // with @Public()), then check @Roles(), then @RequiresTier().
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: RolesGuard },
    { provide: APP_GUARD, useExisting: TierGuard },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
