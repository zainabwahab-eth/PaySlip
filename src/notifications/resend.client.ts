import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service.js';

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Resend keeps this for 24 h and will not send the same key twice. */
  idempotencyKey: string;
}

export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Thin client for the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
@Injectable()
export class ResendClient {
  private static readonly URL = 'https://api.resend.com/emails';
  private static readonly TIMEOUT_MS = 10_000;

  constructor(private readonly config: AppConfigService) {}

  async send(email: OutgoingEmail): Promise<{ id: string }> {
    let res: Response;
    try {
      res = await fetch(ResendClient.URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.get('RESEND_API_KEY')}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': email.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: this.config.get('EMAIL_FROM'),
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
        }),
        signal: AbortSignal.timeout(ResendClient.TIMEOUT_MS),
      });
    } catch (err) {
      throw new EmailSendError(
        `email provider unreachable: ${(err as Error).name}`,
      );
    }

    const body = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };
    if (!res.ok || !body.id) {
      // Resend's message describes the problem; it never echoes our API key.
      throw new EmailSendError(
        `email provider rejected the message (${res.status} ${body.name ?? ''}: ${body.message ?? 'no message'})`,
        res.status,
      );
    }
    return { id: body.id };
  }
}
