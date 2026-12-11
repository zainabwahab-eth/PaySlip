import { describe, expect, it } from 'vitest';
import {
  signHePaidPayload,
  verifyHePaidSignature,
} from './webhook-signature.js';

const secret = 'whsec_test_123';
const body = '{"id":"evt_1","type":"wallet.credited"}';
const now = 1_796_000_000;

describe('HePaid webhook signature', () => {
  it('accepts a valid, fresh signature', () => {
    expect(
      verifyHePaidSignature(
        Buffer.from(body),
        signHePaidPayload(body, secret, now),
        secret,
        now,
      ),
    ).toEqual({
      ok: true,
    });
  });

  it('is keyed with the whole secret including whsec_', () => {
    const header = signHePaidPayload(body, 'test_123', now);
    expect(
      verifyHePaidSignature(Buffer.from(body), header, secret, now),
    ).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a changed body or a wrong secret', () => {
    const header = signHePaidPayload(body, secret, now);
    expect(
      verifyHePaidSignature(Buffer.from(`${body} `), header, secret, now),
    ).toMatchObject({ reason: 'mismatch' });
    expect(
      verifyHePaidSignature(Buffer.from(body), header, 'whsec_other', now),
    ).toMatchObject({ reason: 'mismatch' });
  });

  it('rejects deliveries older than 5 minutes', () => {
    const header = signHePaidPayload(body, secret, now - 301);
    expect(
      verifyHePaidSignature(Buffer.from(body), header, secret, now),
    ).toEqual({ ok: false, reason: 'stale' });
    const ok = signHePaidPayload(body, secret, now - 299);
    expect(verifyHePaidSignature(Buffer.from(body), ok, secret, now)).toEqual({
      ok: true,
    });
  });

  it.each([
    undefined,
    '',
    't=abc,v1=00',
    `t=${now}`,
    `v1=${'a'.repeat(64)}`,
    `t=${now},v1=xyz`,
  ])('rejects a missing or malformed header %j', (header) => {
    expect(
      verifyHePaidSignature(Buffer.from(body), header, secret, now).ok,
    ).toBe(false);
  });
});
