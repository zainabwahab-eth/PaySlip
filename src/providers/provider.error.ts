/**
 * A provider call that could not give an answer: network failure, timeout,
 * 5xx, rate limit, or a problem with our own credentials or account. Callers
 * map it to `provider_unavailable`; the details are logged, never returned.
 */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: 'dojah' | 'hepaid',
    readonly detail: string,
    readonly status?: number,
  ) {
    super(`${provider} unavailable: ${detail}`);
    this.name = 'ProviderUnavailableError';
  }
}

/** The provider answered with a definite business error (4xx with a code). */
export class ProviderRejectedError extends Error {
  constructor(
    readonly provider: 'dojah' | 'hepaid',
    readonly status: number,
    readonly code: string,
    readonly providerMessage: string,
  ) {
    super(`${provider} rejected the request: ${code}`);
    this.name = 'ProviderRejectedError';
  }
}
