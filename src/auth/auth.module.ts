import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdminAuthController } from '../admin/admin-auth.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionsController } from './sessions.controller.js';
import { JwtAuthGuard, RolesGuard, TierGuard } from './guards.js';
import { TokensService } from './tokens.service.js';

@Module({
  // Secrets and options are passed per call from validated config.
  imports: [JwtModule.register({})],
  controllers: [AuthController, AdminAuthController, SessionsController],
  providers: [AuthService, TokensService, JwtAuthGuard, RolesGuard, TierGuard],
  exports: [TokensService, JwtAuthGuard, RolesGuard, TierGuard],
})
export class AuthModule {}
