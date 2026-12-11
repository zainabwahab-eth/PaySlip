import { describe, expect, it } from 'vitest';
import { checkSelfie, SELFIE_MAX_BYTES } from './selfie.js';

const jpeg = (size: number) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(size - 4, 1),
  ]);
const png = (size: number) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(size - 8, 1),
  ]);

describe('selfie validation', () => {
  it('accepts JPEG and PNG, with or without a data URL prefix', () => {
    expect(checkSelfie(jpeg(10_000).toString('base64'))).toMatchObject({
      ok: true,
      mime: 'image/jpeg',
      bytes: 10_000,
    });
    expect(
      checkSelfie(`data:image/png;base64,${png(4_000).toString('base64')}`),
    ).toMatchObject({
      ok: true,
      mime: 'image/png',
    });
  });

  it('rejects what the sandbox would happily accept', () => {
    expect(checkSelfie('notbase64!!')).toEqual({
      ok: false,
      reason: 'not_base64',
    });
    expect(checkSelfie('')).toEqual({ ok: false, reason: 'not_base64' });
    expect(checkSelfie(jpeg(100).toString('base64'))).toEqual({
      ok: false,
      reason: 'too_small',
    });
    expect(checkSelfie(Buffer.alloc(10_000, 7).toString('base64'))).toEqual({
      ok: false,
      reason: 'unsupported_format',
    });
    expect(checkSelfie(jpeg(SELFIE_MAX_BYTES + 3).toString('base64'))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });
});
