import { Injectable, Logger } from '@nestjs/common';
import type { IdType } from '../../generated/prisma/enums.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { FaceMatchResult, LivenessResult } from '../../kyc/kyc-rules.js';
import { ProviderUnavailableError } from '../provider.error.js';

const TIMEOUT_MS = 30_000;

export type IdentityLookup = { found: true } | { found: false };
export type SelfieVerification =
  ({ found: true } & FaceMatchResult) | { found: false };

interface DojahEntity {
  entity?: Record<string, unknown>;
  error?: string;
}

/**
 * Dojah KYC API (docs: docs.dojah.io). Returned records contain names,
 * dates of birth, phone numbers and photos: none of it is logged, stored or
 * passed on. Callers only get the facts they need.
 */
@Injectable()
export class DojahClient {
  private readonly logger = new Logger(DojahClient.name);

  constructor(private readonly config: AppConfigService) {}

  /** Identity stage: does this NIN/BVN exist? */
  async lookupIdentity(
    idType: IdType,
    idNumber: string,
  ): Promise<IdentityLookup> {
    const path =
      idType === 'NIN'
        ? `/api/v1/kyc/nin?nin=${encodeURIComponent(idNumber)}`
        : `/api/v1/kyc/bvn/full?bvn=${encodeURIComponent(idNumber)}`;
    const res = await this.request(
      'GET',
      path,
      `lookup_${idType.toLowerCase()}`,
    );
    if (res.notFound) return { found: false };
    return { found: Boolean(res.body.entity) };
  }

  /** Liveness stage, part 1: is the selfie a real, live, single person? */
  async checkLiveness(imageBase64: string): Promise<LivenessResult> {
    const res = await this.request('POST', '/api/v1/ml/liveness', 'liveness', {
      image: imageBase64,
    });
    const entity = res.body.entity ?? {};
    const liveness = (entity.liveness ?? {}) as {
      liveness_check?: unknown;
      liveness_probability?: unknown;
    };
    const face = (entity.face ?? {}) as {
      face_detected?: unknown;
      multiface_detected?: unknown;
    };
    return {
      livenessCheck: liveness.liveness_check === true,
      probability:
        typeof liveness.liveness_probability === 'number'
          ? liveness.liveness_probability
          : null,
      faceDetected: face.face_detected === true,
      multipleFaces: face.multiface_detected === true,
    };
  }

  /** Liveness stage, part 2: does the selfie match the photo on the ID record? */
  async verifySelfie(
    idType: IdType,
    idNumber: string,
    imageBase64: string,
  ): Promise<SelfieVerification> {
    const body =
      idType === 'NIN'
        ? { nin: idNumber, selfie_image: imageBase64 }
        : { bvn: idNumber, selfie_image: imageBase64 };
    const path =
      idType === 'NIN' ? '/api/v1/kyc/nin/verify' : '/api/v1/kyc/bvn/verify';
    const res = await this.request(
      'POST',
      path,
      `selfie_${idType.toLowerCase()}`,
      body,
    );
    if (res.notFound) return { found: false };
    const sv = (res.body.entity?.selfie_verification ?? {}) as {
      match?: unknown;
      confidence_value?: unknown;
    };
    return {
      found: true,
      match: sv.match === true,
      confidence:
        typeof sv.confidence_value === 'number' ? sv.confidence_value : null,
    };
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    op: string,
    body?: unknown,
  ): Promise<{ notFound: boolean; body: DojahEntity }> {
    let res: Response;
    try {
      res = await fetch(`${this.config.get('DOJAH_BASE_URL')}${path}`, {
        method,
        headers: {
          Authorization: this.config.get('DOJAH_SECRET_KEY'),
          AppId: this.config.get('DOJAH_APP_ID'),
          'Content-Type': 'application/json',
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.warn(
        { op, err: (err as Error).name },
        'Dojah request failed',
      );
      throw new ProviderUnavailableError(
        'dojah',
        `${op}: ${(err as Error).name}`,
      );
    }

    const parsed = (await res.json().catch(() => ({}))) as DojahEntity;
    if (res.ok) return { notFound: false, body: parsed };

    // Not-found answers (confirmed in the sandbox): lookups and NIN verify
    // give 404; BVN verify gives 400 "BVN Not Found".
    const message = typeof parsed.error === 'string' ? parsed.error : '';
    if (
      res.status === 404 ||
      (res.status === 400 &&
        /not found|invalid (bvn|nin)|wrong (bvn|nin)/i.test(message))
    ) {
      return { notFound: true, body: parsed };
    }
    // 400 (malformed input), 401/402 (our keys or wallet), 424 (upstream), 429, 5xx.
    // The message is Dojah's own short error text, never a record.
    this.logger.error(
      { op, status: res.status, providerError: message.slice(0, 120) },
      'Dojah error',
    );
    throw new ProviderUnavailableError(
      'dojah',
      `${op}: HTTP ${res.status}`,
      res.status,
    );
  }
}
