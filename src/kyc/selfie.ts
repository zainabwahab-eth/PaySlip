/** Limits for a selfie upload, checked by PaySplit before any provider call. */
export const SELFIE_MIN_BYTES = 2 * 1024;
export const SELFIE_MAX_BYTES = 5 * 1024 * 1024;

export type SelfieCheck =
  | {
      ok: true;
      base64: string;
      mime: 'image/jpeg' | 'image/png';
      bytes: number;
    }
  | {
      ok: false;
      reason: 'not_base64' | 'unsupported_format' | 'too_small' | 'too_large';
    };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Accepts raw base64 or a `data:image/...;base64,` URL and checks that the
 * bytes are really a JPEG or PNG of a sensible size. The Dojah sandbox accepts
 * anything, so this is the only image check in test mode.
 */
export function checkSelfie(input: string): SelfieCheck {
  const raw = input
    .trim()
    .replace(/^data:image\/[a-z+]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!raw || raw.length % 4 !== 0 || !BASE64.test(raw))
    return { ok: false, reason: 'not_base64' };

  const bytes =
    Math.floor((raw.length * 3) / 4) -
    (raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0);
  if (bytes > SELFIE_MAX_BYTES) return { ok: false, reason: 'too_large' };
  if (bytes < SELFIE_MIN_BYTES) return { ok: false, reason: 'too_small' };

  const head = Buffer.from(raw.slice(0, 16), 'base64');
  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isPng = head
    .subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!isJpeg && !isPng) return { ok: false, reason: 'unsupported_format' };

  return {
    ok: true,
    base64: raw,
    mime: isJpeg ? 'image/jpeg' : 'image/png',
    bytes,
  };
}
