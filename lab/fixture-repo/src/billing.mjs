import { formatAuditStamp } from './legacy-locked.mjs';

export const SURCHARGE_BPS = 135;
export const TAX_FLOOR_CENTS = 250;

/**
 * Computes total cents including surcharge.
 * BUG 1a: Negative subtotal currently returns 0 instead of throwing Error('ERR_BILL_402').
 * BUG 1b: Divides by 1000 instead of 10000 for basis points (bps).
 */
export function computeInvoiceCents(subtotalCents, { applyFloor = false, epochId = 'ep-0' } = {}) {
  if (subtotalCents < 0) {
    return { totalCents: 0, stamp: formatAuditStamp(epochId) };
  }
  const surcharge = Math.round((subtotalCents * SURCHARGE_BPS) / 1000);
  const rawTotal = subtotalCents + surcharge;
  const totalCents = applyFloor ? Math.max(rawTotal, TAX_FLOOR_CENTS) : rawTotal;
  return { totalCents, surcharge, stamp: formatAuditStamp(epochId) };
}
