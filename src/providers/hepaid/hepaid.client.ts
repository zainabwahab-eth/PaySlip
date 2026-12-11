import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../provider.error.js';

const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

interface Envelope<T> {
  success: boolean;
  data: T | null;
  error: { code: string; message: string } | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * HTTP client for the HePaid API (docs: hepaid-docs.tobee.dev).
 *
 * Safe-retry rules: a request is retried only when repeating it cannot do
 * anything twice: reads, and writes that carry an Idempotency-Key (HePaid
 * replays the stored answer, and releases the key after a 5xx). Retried on
 * network errors, timeouts, 5xx, 429 and `idempotency_in_progress`, at most
 * 3 attempts with backoff. Any other 4xx is a definite answer and is
 * returned as a ProviderRejectedError. Request bodies are never logged: they
 * can hold identity numbers.
 */
@Injectable()
export class HePaidClient {
  private readonly logger = new Logger(HePaidClient.name);

  constructor(private readonly config: AppConfigService) {}

  /** Every reference and Idempotency-Key we send starts with this (the test key is shared). */
  get prefix(): string {
    return this.config.get('HEPAID_REF_PREFIX');
  }

  async get<T>(
    path: string,
    op: string,
  ): Promise<{ status: number; data: T | null; error: Envelope<T>['error'] }> {
    return this.send<T>('GET', path, op);
  }

  async post<T>(
    path: string,
    op: string,
    body: unknown,
    idempotencyKey: string,
  ): Promise<T> {
    if (!idempotencyKey.startsWith(this.prefix)) {
      throw new Error('HePaid Idempotency-Key must carry HEPAID_REF_PREFIX');
    }
    const res = await this.send<T>('POST', path, op, body, idempotencyKey);
    if (res.error || res.data === null) {
      throw new ProviderRejectedError(
        'hepaid',
        res.status,
        res.error?.code ?? 'unknown',
        res.error?.message ?? '',
      );
    }
    return res.data;
  }

  private async send<T>(
    method: 'GET' | 'POST',
    path: string,
    op: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<{ status: number; data: T | null; error: Envelope<T>['error'] }> {
    let lastProblem = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) await sleep(attempt === 2 ? 1_000 : 3_000);
      let res: Response;
      try {
        res = await fetch(`${this.config.get('HEPAID_BASE_URL')}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.config.get('HEPAID_SECRET_KEY')}`,
            'Content-Type': 'application/json',
            ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        lastProblem = (err as Error).name;
        this.logger.warn(
          { op, attempt, err: lastProblem },
          'HePaid request failed',
        );
        continue;
      }

      const env = (await res.json().catch(() => null)) as Envelope<T> | null;
      const code = env?.error?.code;
      const retryable =
        res.status >= 500 ||
        res.status === 429 ||
        code === 'idempotency_in_progress';
      if (retryable) {
        lastProblem = `HTTP ${res.status}${code ? ` ${code}` : ''}`;
        this.logger.warn(
          { op, attempt, status: res.status, code },
          'HePaid retryable error',
        );
        if (res.status === 429) {
          const after = Number(res.headers.get('retry-after'));
          if (after > 0 && after <= 10) await sleep(after * 1000);
        }
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        this.logger.error(
          { op, status: res.status, code },
          'HePaid refused our credentials',
        );
        throw new ProviderUnavailableError(
          'hepaid',
          `${op}: ${code ?? res.status}`,
          res.status,
        );
      }
      if (!env)
        throw new ProviderUnavailableError(
          'hepaid',
          `${op}: unreadable response`,
          res.status,
        );
      if (!res.ok)
        this.logger.warn(
          { op, status: res.status, code },
          'HePaid rejected the request',
        );
      return { status: res.status, data: env.data, error: env.error };
    }
    throw new ProviderUnavailableError('hepaid', `${op}: ${lastProblem}`);
  }
}
