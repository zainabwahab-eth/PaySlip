import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto/hashing.js';

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'malformed' | 'mismatch' | 'stale' };

/**
 * HePaid-Signature: `t=<unix seconds>,v1=<hex>`. v1 is HMAC-SHA256 of
 * `${t}.${rawBody}` keyed with the whole `whsec_…` secret. Compared in
 * constant time; deliveries older (or newer) than 5 minutes are refused.
 */
export function verifyHePaidSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): SignatureCheck {
  if (!header) return { ok: false, reason: 'missing' };
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !/^\d+$/.test(t) || !v1 || !/^[0-9a-f]{64}$/.test(v1))
    return { ok: false, reason: 'malformed' };
  const expected = createHmac('sha256', secret)
    .update(`${t}.`)
    .update(rawBody)
    .digest('hex');
  if (!safeEqual(v1, expected)) return { ok: false, reason: 'mismatch' };
  if (Math.abs(nowSeconds - Number(t)) > WEBHOOK_TOLERANCE_SECONDS)
    return { ok: false, reason: 'stale' };
  return { ok: true };
}

/** Builds a header the way HePaid does (used by tests and local tools). */
export function signHePaidPayload(
  rawBody: string,
  secret: string,
  t = Math.floor(Date.now() / 1000),
): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}
