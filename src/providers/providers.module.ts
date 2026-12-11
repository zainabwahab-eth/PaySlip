import { Global, Module } from '@nestjs/common';
import { DojahClient } from './dojah/dojah.client.js';
import { HePaidClient } from './hepaid/hepaid.client.js';
import { HePaidProvider } from './hepaid/hepaid.provider.js';
import { PAYMENT_PROVIDER } from './payment-provider.js';

@Global()
@Module({
  providers: [
    DojahClient,
    HePaidClient,
    HePaidProvider,
    { provide: PAYMENT_PROVIDER, useExisting: HePaidProvider },
  ],
  exports: [DojahClient, HePaidClient, PAYMENT_PROVIDER],
})
export class ProvidersModule {}
