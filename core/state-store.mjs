/**
 * @fileoverview Atomic JSON state store with Windows lock retries, backup recovery, and circuit breaker.
 */

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function createInitialState(conversationId = '') {
  return {
    schemaVersion: 1,
    conversationId: String(conversationId || ''),
    phase: 'INIT',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    goalContract: {
      primaryGoal: '',
      pinnedAtStep: -1,
      constraints: [],
    },
    activeFiles: [],
    activeErrors: [],
    readLedger: {},
    duplicateReadsBlocked: 0,
    deltaSkips: 0,
    editsSinceLastPass: 0,
    lastVerifyPassStep: -1,
    lastRehydratedCheckpointStep: -1,
    rehydrationCount: 0,
    stopGateLastFiredKey: '',
    stopGateCount: 0,
    recoveredFromCorruption: false,
  };
}

/**
 * Resolves the state directory for a session (inside its Antigravity artifact dir when available).
 * @param {Record<string, unknown>} payload
 * @returns {string}
 */
export function resolveStateDir(payload = {}) {
  const artDir = typeof payload.artifactDirectoryPath === 'string' ? payload.artifactDirectoryPath.trim() : '';
  if (artDir) {
    return join(artDir, 'compact-kit');
  }
  const convId = String(payload.conversationId || 'ephemeral').replace(/[^a-zA-Z0-9_-]/g, '_');
  return join(tmpdir(), 'agy-compact-kit', convId);
}

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // short bounded busy-wait for Windows EBUSY rename retry (max 25ms)
  }
}

/**
 * Atomically writes a JSON file with `.bak` snapshot and Windows EBUSY/EPERM retry.
 * @param {string} targetPath
 * @param {unknown} data
 * @param {{ keepBackup?: boolean }} [opts]
 */
export function writeJsonAtomicSync(targetPath, data, { keepBackup = true } = {}) {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`;

  writeFileSync(tmpPath, content, { encoding: 'utf8' });

  if (keepBackup && existsSync(targetPath)) {
    try {
      copyFileSync(targetPath, `${targetPath}.bak`);
    } catch {
      // Non-fatal if backup copy transiently fails
    }
  }

  let renamed = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      renameSync(tmpPath, targetPath);
      renamed = true;
      break;
    } catch (err) {
      const code = err && typeof err === 'object' ? err.code : '';
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 2) {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }

  if (!renamed) {
    try {
      writeFileSync(targetPath, content, { encoding: 'utf8' });
    } finally {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Loads session state with automatic `.bak` recovery if primary JSON is corrupted.
 * @param {string} stateDir
 * @param {string} conversationId
 * @returns {{ state: ReturnType<typeof createInitialState>, statePath: string }}
 */
export function loadSessionState(stateDir, conversationId) {
  const statePath = join(stateDir, 'state.json');
  const bakPath = `${statePath}.bak`;

  const tryRead = (p) => {
    if (!existsSync(p)) return null;
    const raw = readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  };

  let primaryCorrupt = false;
  try {
    const primary = tryRead(statePath);
    if (primary) {
      return { state: { ...createInitialState(conversationId), ...primary }, statePath };
    }
  } catch {
    primaryCorrupt = true;
  }

  if (primaryCorrupt) {
    try {
      const backup = tryRead(bakPath);
      if (backup) {
        const recovered = { ...createInitialState(conversationId), ...backup, recoveredFromCorruption: true };
        writeJsonAtomicSync(statePath, recovered, { keepBackup: false });
        logError(stateDir, 'Recovered state.json from state.json.bak after corruption');
        return { state: recovered, statePath };
      }
    } catch {
      // Both primary and backup unreadable
    }
    const fresh = { ...createInitialState(conversationId), recoveredFromCorruption: true };
    logError(stateDir, 'Primary and backup state.json unreadable; initialized fresh state');
    return { state: fresh, statePath };
  }

  return { state: createInitialState(conversationId), statePath };
}

export function saveSessionState(statePath, state) {
  state.updatedAt = new Date().toISOString();
  writeJsonAtomicSync(statePath, state, { keepBackup: true });
}

export function logError(stateDir, message) {
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(join(stateDir, 'error.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {
    // never throw from error logger
  }
}

export function appendMetric(stateDir, record) {
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(join(stateDir, 'metrics.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`, 'utf8');
  } catch {
    // never throw from metric logger
  }
}

// ---------------------------------------------------------------------------
// Circuit Breaker (auto-bypasses hooks after N consecutive failures)
// ---------------------------------------------------------------------------

function resolveBreakerPath(stateDir) {
  return join(stateDir, 'circuit-breaker.json');
}

export function readCircuitBreaker(stateDir, nowMs = Date.now()) {
  const p = resolveBreakerPath(stateDir);
  if (!existsSync(p)) {
    return { isOpen: false, consecutiveErrors: 0, openUntilMs: 0, lastError: '' };
  }
  try {
    const data = JSON.parse(readFileSync(p, 'utf8'));
    const openUntilMs = Number(data.openUntilMs || 0);
    const isOpen = openUntilMs > nowMs;
    return {
      isOpen,
      consecutiveErrors: Number(data.consecutiveErrors || 0),
      openUntilMs,
      lastError: String(data.lastError || ''),
    };
  } catch {
    return { isOpen: false, consecutiveErrors: 0, openUntilMs: 0, lastError: '' };
  }
}

export function recordBreakerSuccess(stateDir) {
  const p = resolveBreakerPath(stateDir);
  if (!existsSync(p)) return;
  try {
    const cur = readCircuitBreaker(stateDir);
    if (cur.consecutiveErrors > 0 || cur.openUntilMs > 0) {
      writeJsonAtomicSync(p, { consecutiveErrors: 0, openUntilMs: 0, lastError: '' }, { keepBackup: false });
    }
  } catch {
    // ignore
  }
}

export function recordBreakerFailure(stateDir, errMessage, { maxConsecutiveErrors = 3, cooldownMinutes = 30 } = {}, nowMs = Date.now()) {
  const p = resolveBreakerPath(stateDir);
  const cur = readCircuitBreaker(stateDir, nowMs);
  const nextCount = cur.consecutiveErrors + 1;
  const openUntilMs = nextCount >= maxConsecutiveErrors ? nowMs + cooldownMinutes * 60 * 1000 : 0;
  try {
    writeJsonAtomicSync(
      p,
      {
        consecutiveErrors: nextCount,
        openUntilMs,
        lastError: String(errMessage || '').slice(0, 500),
        updatedAt: new Date(nowMs).toISOString(),
      },
      { keepBackup: false }
    );
  } catch {
    // ignore
  }
  logError(stateDir, `Hook failure #${nextCount}${openUntilMs ? ' [CIRCUIT OPEN]' : ''}: ${errMessage}`);
  return { consecutiveErrors: nextCount, isOpen: openUntilMs > nowMs };
}
