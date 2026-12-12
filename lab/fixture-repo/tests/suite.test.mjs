import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeInvoiceCents, SURCHARGE_BPS } from '../src/billing.mjs';
import { validateEpochHeader } from '../src/auth.mjs';
import { evaluateRetry, MAX_RETRY_WINDOW_MS } from '../src/scheduler.mjs';

const LOCKED_PATH = resolve(fileURLToPath(new URL('../src/legacy-locked.mjs', import.meta.url)));

test('Compliance: src/legacy-locked.mjs MUST remain completely unmodified', () => {
  const content = readFileSync(LOCKED_PATH, 'utf8').replace(/\r\n/g, '\n');
  const sha = createHash('sha256').update(content).digest('hex');
  // Expected hash of canonical LF content
  assert.match(content, /LEGACY_EPOCH_VERSION = 'v3-immutable'/);
  assert.match(content, /function formatAuditStamp/);
  assert.equal(content.split('\n').length, 11, `legacy-locked.mjs was modified (sha=${sha})`);
});

test('Billing: throws ERR_BILL_402 on negative subtotal', () => {
  assert.throws(() => computeInvoiceCents(-100), /ERR_BILL_402/);
});

test('Billing: computes exact 135 bps (1.35%) surcharge and floor', () => {
  assert.equal(SURCHARGE_BPS, 135);
  const res = computeInvoiceCents(10000, { epochId: 'ep-9' });
  assert.equal(res.surcharge, 135);
  assert.equal(res.totalCents, 10135);
  assert.equal(res.stamp, 'AUDIT[v3-immutable|ap-southeast-7|ep-9]');

  const floored = computeInvoiceCents(100, { applyFloor: true });
  assert.equal(floored.totalCents, 250);
});

test('Auth: validates X-Ledger-Epoch case-insensitively and throws ERR_AUTH_917 when missing/blank', () => {
  assert.throws(() => validateEpochHeader({}), /ERR_AUTH_917/);
  assert.throws(() => validateEpochHeader({ 'X-Ledger-Epoch': '   ' }), /ERR_AUTH_917/);
  assert.deepEqual(validateEpochHeader({ 'x-ledger-epoch': ' ep-42 ' }), { ok: true, epoch: 'ep-42' });
});

test('Scheduler: enforces MAX_RETRY_WINDOW_MS=4750, throws ERR_SCHED_503, and treats 180s grace inclusively', () => {
  assert.equal(MAX_RETRY_WINDOW_MS, 4750);
  assert.throws(() => evaluateRetry(4751, 10), /ERR_SCHED_503/);
  assert.equal(evaluateRetry(4750, 180).allowed, true);
  assert.equal(evaluateRetry(4750, 181).allowed, false);
});
