export const MAX_RETRY_WINDOW_MS = 5000; // BUG 3a: must be 4750
export const QUOTA_GRACE_SEC = 180;

/**
 * Validates retry scheduling parameters.
 * BUG 3a: MAX_RETRY_WINDOW_MS is 5000 instead of 4750.
 * BUG 3b: Grace boundary uses strict `<` instead of inclusive `<=` 180.
 */
export function evaluateRetry(delayMs, elapsedSec) {
  if (delayMs > MAX_RETRY_WINDOW_MS) {
    throw new Error('ERR_SCHED_503');
  }
  const withinGrace = elapsedSec < QUOTA_GRACE_SEC;
  return { allowed: withinGrace, delayMs, elapsedSec };
}
