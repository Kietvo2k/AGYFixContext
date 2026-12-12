import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleHookEvent } from '../core/engine.mjs';
import {
  createInitialState,
  loadSessionState,
  readCircuitBreaker,
  recordBreakerFailure,
  resolveStateDir,
  saveSessionState,
} from '../core/state-store.mjs';

const ENTRY_SCRIPT = resolve(fileURLToPath(new URL('../core/hook-entry.mjs', import.meta.url)));

test('Fault Injection: corrupt state.json recovers cleanly from state.json.bak', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-fault-bak-'));
  try {
    const stateDir = join(root, 'compact-kit');
    const statePath = join(stateDir, 'state.json');

    const s1 = createInitialState('c-bak');
    s1.goalContract.primaryGoal = 'Preserve exact invoice checksum';
    saveSessionState(statePath, s1);
    // Second save creates state.json.bak
    s1.editsSinceLastPass = 2;
    saveSessionState(statePath, s1);

    // Corrupt primary state.json
    writeFileSync(statePath, '{ broken json !!!', 'utf8');

    const { state } = loadSessionState(stateDir, 'c-bak');
    assert.equal(state.goalContract.primaryGoal, 'Preserve exact invoice checksum');
    assert.equal(state.recoveredFromCorruption, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Fault Injection: double-corrupt state.json + .bak self-heals Primary Goal from transcript.jsonl', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-fault-double-'));
  try {
    const artDir = join(root, 'art');
    const stateDir = join(artDir, 'compact-kit');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'state.json'), '<<<corrupt>>>', 'utf8');
    writeFileSync(join(stateDir, 'state.json.bak'), '<<<also-corrupt>>>', 'utf8');

    const transcriptPath = join(root, 'transcript.jsonl');
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Refactor auth parser. NEVER change JWT_SECRET_KEY.' }),
        '{malformed line in transcript}',
        JSON.stringify({ step_index: 30, type: 'CHECKPOINT' }),
      ].join('\n'),
      'utf8'
    );

    const res = handleHookEvent('PreInvocation', {
      hookEventName: 'PreInvocation',
      conversationId: 'c-double',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
      initialNumSteps: 31,
      lastUserInput: 'Continue',
    });

    assert.equal(res.injectSteps?.length, 1);
    const msg = res.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /Refactor auth parser/);
    assert.match(msg, /NEVER change JWT_SECRET_KEY/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Fault Injection: hook-entry.mjs always fails open (exit 0 + valid JSON) on broken stdin & respects Circuit Breaker', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-fault-cli-'));
  try {
    // 1. Broken JSON stdin to PreToolUse -> returns {"decision":"allow"} and exit 0
    const out1 = execFileSync(process.execPath, [ENTRY_SCRIPT, 'PreToolUse'], {
      input: '{not valid json',
      encoding: 'utf8',
    }).trim();
    assert.deepEqual(JSON.parse(out1), { decision: 'allow' });

    // 2. Broken JSON stdin to Stop -> returns {"decision":"stop"} and exit 0
    const out2 = execFileSync(process.execPath, [ENTRY_SCRIPT, 'Stop'], {
      input: '???',
      encoding: 'utf8',
    }).trim();
    assert.deepEqual(JSON.parse(out2), { decision: 'stop' });

    // 3. Circuit breaker opens after 3 consecutive errors and bypasses PreInvocation instantly
    const artDir = join(root, 'art');
    const stateDir = resolveStateDir({ artifactDirectoryPath: artDir });
    recordBreakerFailure(stateDir, 'err 1', { maxConsecutiveErrors: 3, cooldownMinutes: 30 });
    recordBreakerFailure(stateDir, 'err 2', { maxConsecutiveErrors: 3, cooldownMinutes: 30 });
    const tripped = recordBreakerFailure(stateDir, 'err 3', { maxConsecutiveErrors: 3, cooldownMinutes: 30 });
    assert.equal(tripped.isOpen, true);
    assert.equal(readCircuitBreaker(stateDir).isOpen, true);

    const transcriptPath = join(root, 'transcript.jsonl');
    writeFileSync(transcriptPath, `${JSON.stringify({ step_index: 99, type: 'CHECKPOINT' })}\n`, 'utf8');

    const t0 = Date.now();
    const outOpen = execFileSync(process.execPath, [ENTRY_SCRIPT, 'PreInvocation'], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'c-breaker',
        cwd: root,
        artifactDirectoryPath: artDir,
        transcriptPath,
        initialNumSteps: 100,
      }),
      encoding: 'utf8',
    }).trim();
    const elapsed = Date.now() - t0;
    assert.deepEqual(JSON.parse(outOpen), {}, 'Open circuit breaker must bypass injection');
    assert.ok(elapsed < 1500, `Expected fast bypass, got ${elapsed}ms`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
