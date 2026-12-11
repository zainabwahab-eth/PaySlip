/** Exponential backoff: 30 s, 1 min, 2 min, 4 min … capped at 1 hour. */
export function backoffMs(attempt: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 60 * 60_000);
}

/** A RUNNING job whose worker vanished (crash, instance stopped) is retried after this. */
export const STALE_LOCK_MS = 5 * 60_000;

/** A tick stops claiming new jobs after this, so it ends well within Cloud Scheduler's timeout. */
export const TICK_BUDGET_MS = 45_000;

/** Finished jobs are deleted after a week. */
export const JOB_RETENTION_MS = 7 * 24 * 60 * 60_000;
