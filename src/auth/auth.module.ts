import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdminAuthController } from '../admin/admin-auth.controller.js';
import { MeController } from '../users/me.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard, RolesGuard } from './guards.js';
import { TokensService } from './tokens.service.js';

@Module({
  // Secrets and options are passed per call from validated config.
  imports: [JwtModule.register({})],
  controllers: [AuthController, AdminAuthController, MeController],
  providers: [AuthService, TokensService, JwtAuthGuard, RolesGuard],
  exports: [TokensService, JwtAuthGuard, RolesGuard],
})
export class AuthModule {}
