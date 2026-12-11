/**
 * JSON replacer for Express. Money is BigInt kobo internally; the API sends it
 * as a JSON integer. Every amount the system accepts is far below 2^53, so the
 * conversion is exact; anything larger is sent as a string rather than
 * silently losing precision.
 */
export function bigintReplacer(_key: string, value: unknown): unknown {
  if (typeof value !== 'bigint') return value;
  return value <= BigInt(Number.MAX_SAFE_INTEGER) &&
    value >= BigInt(Number.MIN_SAFE_INTEGER)
    ? Number(value)
    : value.toString();
}
