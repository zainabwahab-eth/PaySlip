/**
 * Dojah sandbox spike: NIN and BVN lookups, selfie verification and liveness.
 * Findings are recorded in docs/provider-notes.md.
 *
 *   npm run spike:dojah                       uses a tiny placeholder image
 *   npm run spike:dojah -- --selfie face.jpg  uses a real JPEG selfie
 *
 * Images and identity numbers are never printed; photo fields are summarised.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';

const BASE = process.env.DOJAH_BASE_URL ?? 'https://sandbox.dojah.io';
const APP_ID = process.env.DOJAH_APP_ID;
const SECRET = process.env.DOJAH_SECRET_KEY;
if (!APP_ID || !SECRET) {
  console.error(
    'DOJAH_APP_ID and DOJAH_SECRET_KEY must be set (sandbox keys).',
  );
  process.exit(1);
}

const TEST_NIN = '70123456789';
const TEST_BVN = '22222222222';

// 1x1 white JPEG: enough to see the response shape if the sandbox ignores image content.
const PLACEHOLDER_JPEG =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=';

function selfie(): string {
  const i = process.argv.indexOf('--selfie');
  return i > 0
    ? readFileSync(process.argv[i + 1]).toString('base64')
    : PLACEHOLDER_JPEG;
}

/** Replaces long base64 blobs so output stays readable and free of biometrics. */
function summarise(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'string' && v.length > 200
        ? `[${v.length} chars omitted]`
        : v,
    ),
  );
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: SECRET!,
      AppId: APP_ID!,
      'Content-Type': 'application/json',
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep raw text
  }
  console.log(`\n### ${method} ${path.split('?')[0]} -> ${res.status}`);
  console.log(JSON.stringify(summarise(parsed), null, 2));
}

await call('GET', `/api/v1/kyc/nin?nin=${TEST_NIN}`);
await call('GET', `/api/v1/kyc/bvn/full?bvn=${TEST_BVN}`);
await call('POST', '/api/v1/kyc/nin/verify', {
  nin: TEST_NIN,
  selfie_image: selfie(),
  threshold: 90,
});
await call('POST', '/api/v1/kyc/bvn/verify', {
  bvn: TEST_BVN,
  selfie_image: selfie(),
  threshold: 90,
});
// Does the sandbox look at the image? Try without one and with a stricter threshold.
await call('POST', '/api/v1/kyc/nin/verify', { nin: TEST_NIN, threshold: 100 });
// Liveness check on its own.
await call('POST', '/api/v1/ml/liveness', { image: selfie() });
await call('POST', '/api/v1/ml/liveness', {});
// Unknown numbers: what does "not found" look like in the sandbox?
await call('GET', '/api/v1/kyc/nin?nin=12345678901');
await call('GET', '/api/v1/kyc/bvn/full?bvn=12345678901');
await call('POST', '/api/v1/kyc/bvn/verify', {
  bvn: '12345678901',
  selfie_image: selfie(),
});
