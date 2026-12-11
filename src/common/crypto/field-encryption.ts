import { Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service.js';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Derives purpose-specific keys so the encryption key and the hashing key differ. */
function deriveKey(master: Buffer, purpose: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', master, Buffer.alloc(0), `paysplit:${purpose}`, 32),
  );
}

/**
 * AES-256-GCM encryption for sensitive fields (identity numbers, account
 * numbers). Output: `v1.<iv>.<tag>.<ciphertext>`, base64url parts. GCM
 * authenticates the data, so tampering makes decrypt throw.
 */
export class FieldCipher {
  private readonly encKey: Buffer;
  private readonly hashKey: Buffer;

  constructor(masterKeyBase64: string) {
    const master = Buffer.from(masterKeyBase64, 'base64');
    if (master.length !== 32)
      throw new Error('Field encryption key must be 32 bytes');
    this.encKey = deriveKey(master, 'field-encryption');
    this.hashKey = deriveKey(master, 'blind-index');
  }

  encrypt(plain: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.encKey, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv, tag, ct]
      .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
      .join('.');
  }

  decrypt(payload: string): string {
    const [version, iv, tag, ct] = payload.split('.');
    if (version !== VERSION || !iv || !tag || ct === undefined)
      throw new Error('Unrecognised ciphertext');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.encKey,
      Buffer.from(iv, 'base64url'),
      {
        authTagLength: TAG_BYTES,
      },
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  /**
   * Keyed hash for equality lookups (duplicate detection). An 11-digit number
   * has only 10^11 values, so an unkeyed hash could be reversed from a
   * database copy; this one needs the server key.
   */
  blindIndex(kind: string, value: string): string {
    return createHmac('sha256', this.hashKey)
      .update(`${kind}:${value}`)
      .digest('hex');
  }
}

@Injectable()
export class FieldEncryptionService extends FieldCipher {
  constructor(config: AppConfigService) {
    super(config.get('FIELD_ENCRYPTION_KEY'));
  }
}
