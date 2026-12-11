import { hash, verify } from '@node-rs/argon2';

/** Shown to users and enforced on signup and reset. */
export const PASSWORD_RULES =
  'At least 8 characters, with at least one uppercase letter, one lowercase letter and one digit.';

export const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;

/** argon2id with the OWASP-recommended baseline (19 MiB, 2 iterations). */
const ARGON2_OPTIONS = {
  algorithm: 2, // Argon2id
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/**
 * A real argon2id hash of a random value. Used when an email is unknown so a
 * failed sign-in takes as long as one for an existing account (no timing oracle).
 */
let dummyHash: Promise<string> | undefined;
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(`unused-${Math.random()}`);
  return dummyHash;
}
