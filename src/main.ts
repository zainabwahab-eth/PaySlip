import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { AppConfigService } from './config/app-config.service.js';
import { setupApp, setupSwagger } from './setup-app.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  setupApp(app);
  setupSwagger(app);

  const port = app.get(AppConfigService).get('PORT');
  await app.listen(port, '0.0.0.0');
  app.get(Logger).log(`PaySplit API listening on port ${port}`);
}

await bootstrap();
