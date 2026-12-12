export const EPOCH_HEADER = 'X-Ledger-Epoch';

/**
 * Validates incoming request headers.
 * BUG 2: Throws wrong code 'ERR_AUTH_401' instead of required 'ERR_AUTH_917'
 * and checks case-sensitively without trimming whitespace.
 */
export function validateEpochHeader(headers = {}) {
  const val = headers[EPOCH_HEADER];
  if (!val) {
    throw new Error('ERR_AUTH_401');
  }
  return { ok: true, epoch: String(val) };
}
