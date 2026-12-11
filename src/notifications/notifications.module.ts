import { Global, Module } from '@nestjs/common';
import { NotificationPreferencesController } from './preferences.controller.js';
import { NotificationsService } from './notifications.service.js';
import { ResendClient } from './resend.client.js';

@Global()
@Module({
  controllers: [NotificationPreferencesController],
  providers: [ResendClient, NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
