#!/usr/bin/env node
/**
 * @fileoverview Single fail-open hook entrypoint for Antigravity hooks.json.
 * Usage: node core/hook-entry.mjs <SessionStart|PreToolUse|PostToolUse|PreInvocation|Stop>
 *
 * Guarantees:
 * - Always writes valid JSON to stdout and exits 0 (fail-open).
 * - Enforces internal deadline timer below hooks.json timeout.
 * - Trips Circuit Breaker after N consecutive failures so Antigravity is never slowed or broken.
 */

import { handleHookEvent } from './engine.mjs';
import { loadPolicy } from './policy-loader.mjs';
import {
  readCircuitBreaker,
  recordBreakerFailure,
  recordBreakerSuccess,
  resolveStateDir,
} from './state-store.mjs';

const eventName = process.argv[2] || '';

function safeNoopFor(evt) {
  if (evt === 'PreToolUse') return { decision: 'allow' };
  if (evt === 'Stop') return { decision: 'stop' };
  return {};
}

let responded = false;
function emitAndExit(obj) {
  if (responded) return;
  responded = true;
  process.stdout.write(`${JSON.stringify(obj)}\n`);
  process.exit(0);
}

function readStdin(timeoutMs) {
  return new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => reject(new Error(`stdin timeout after ${timeoutMs}ms`)), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  const defaultTimeout = 3500;
  const hardTimer = setTimeout(() => {
    emitAndExit(safeNoopFor(eventName));
  }, defaultTimeout);
  hardTimer.unref?.();

  let stateDir = '';
  let breakerCfg = { maxConsecutiveErrors: 3, cooldownMinutes: 30 };

  try {
    const raw = await readStdin(2000);
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const effectiveEvent = eventName || String(payload.hookEventName || '');
    const { policy } = loadPolicy(payload.cwd || '');
    breakerCfg = policy.circuitBreaker || breakerCfg;
    stateDir = resolveStateDir(payload);

    // Circuit breaker fast-path (<5ms bypass)
    const breaker = readCircuitBreaker(stateDir);
    if (breaker.isOpen) {
      clearTimeout(hardTimer);
      emitAndExit(safeNoopFor(effectiveEvent));
      return;
    }

    const result = handleHookEvent(effectiveEvent, payload);
    recordBreakerSuccess(stateDir);
    clearTimeout(hardTimer);
    emitAndExit(result);
  } catch (err) {
    if (stateDir) {
      recordBreakerFailure(stateDir, err?.message || String(err), breakerCfg);
    }
    clearTimeout(hardTimer);
    emitAndExit(safeNoopFor(eventName));
  }
}

main();
