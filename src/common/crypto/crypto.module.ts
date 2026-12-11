import { Global, Module } from '@nestjs/common';
import { FieldEncryptionService } from './field-encryption.js';

@Global()
@Module({
  providers: [FieldEncryptionService],
  exports: [FieldEncryptionService],
})
export class CryptoModule {}
