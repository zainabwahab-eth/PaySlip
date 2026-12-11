import { Global, Module } from '@nestjs/common';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';
import { NotificationPreferencesController } from './preferences.controller.js';
import { NotificationsService } from './notifications.service.js';
import { ResendClient } from './resend.client.js';

@Global()
@Module({
  controllers: [NotificationPreferencesController, InboxController],
  providers: [ResendClient, NotificationsService, InboxService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
