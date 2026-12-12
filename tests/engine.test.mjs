import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleHookEvent } from '../core/engine.mjs';
import { loadSessionState, resolveStateDir } from '../core/state-store.mjs';

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-engine-'));
  const artDir = join(root, 'artifact');
  const transcriptPath = join(root, 'transcript.jsonl');
  const sampleFile = join(root, 'billing.mjs');
  writeFileSync(
    sampleFile,
    [
      'export const TAX_RATE = 0.085;',
      'export function computeTotal(subtotal) {',
      '  return Math.round(subtotal * (1 + TAX_RATE) * 100) / 100;',
      '}',
    ].join('\n'),
    'utf8'
  );
  return { root, artDir, transcriptPath, sampleFile };
}

test('CompactCore: pins Goal Contract, tracks active files/errors, and injects one-shot rehydration per checkpoint', () => {
  const { root, artDir, transcriptPath, sampleFile } = makeTempEnv();
  try {
    const base = {
      conversationId: 'conv-1',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
    };

    // 1. SessionStart + PreInvocation pins primary goal and constraints (English + Vietnamese)
    handleHookEvent('SessionStart', { ...base, hookEventName: 'SessionStart' });
    const pre1 = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 1,
      lastUserInput:
        'Fix billing rounding bug. NEVER modify legacy-invoice.mjs. Bắt buộc giữ nguyên mã lỗi ERR_BILL_402.',
    });
    assert.deepEqual(pre1, {}, 'No injection before any checkpoint');

    // 2. PostToolUse tracks edit_file and failing test command
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 4,
      toolCall: { name: 'edit_file', args: { Path: sampleFile } },
      error: '',
    });
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 5,
      toolCall: { name: 'run_command', args: { CommandLine: 'node --test billing.test.mjs' } },
      error: 'exit status 1: expected 108.50 got 108.51',
    });

    // 3. Simulate CHECKPOINT #20 appearing in transcript.jsonl
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ step_index: 20, type: 'CHECKPOINT', created_at: '2026-12-12T00:00:00Z', input_tokens: 1500, cache_read_tokens: 180000, output_tokens: 3200 })}\n`,
      'utf8'
    );

    // 4. First PreInvocation after CHECKPOINT #20 injects Rehydration Packet ONCE
    const preAfterCompact = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 21,
      lastUserInput: 'Continue fixing billing',
    });
    assert.equal(Array.isArray(preAfterCompact.injectSteps), true);
    assert.equal(preAfterCompact.injectSteps.length, 1);
    const msg = preAfterCompact.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /Checkpoint #20/);
    assert.match(msg, /NEVER modify legacy-invoice\.mjs/);
    assert.match(msg, /ERR_BILL_402/);
    assert.match(msg, /exit status 1: expected 108\.50 got 108\.51/);
    assert.match(msg, /L1: export const TAX_RATE = 0\.085;/);

    // 5. Next PreInvocation for the SAME CHECKPOINT #20 MUST NOT inject again (KV-cache safety)
    const preNextTurn = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 22,
      lastUserInput: 'Run tests now',
    });
    assert.deepEqual(preNextTurn, {}, 'Must not re-inject for already-rehydrated checkpoint');

    // 6. A newer CHECKPOINT #45 DOES trigger fresh rehydration
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ step_index: 20, type: 'CHECKPOINT' })}\n${JSON.stringify({ step_index: 45, type: 'CHECKPOINT' })}\n`,
      'utf8'
    );
    const preSecondCompact = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 46,
      lastUserInput: 'Keep going',
    });
    assert.equal(preSecondCompact.injectSteps?.length, 1);
    assert.match(preSecondCompact.injectSteps[0].systemMessage.systemMessage, /Checkpoint #45/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Stop Verification Gate: fires at most once when errors remain after edits, never loops on continuationActive', () => {
  const { root, artDir, transcriptPath, sampleFile } = makeTempEnv();
  const prevEnv = process.env.AGY_COMPACT_POLICY_PATH;
  const customPolicyPath = join(root, 'policy-stop.json');
  writeFileSync(customPolicyPath, JSON.stringify({ layers: { stopVerifyGate: true } }), 'utf8');
  process.env.AGY_COMPACT_POLICY_PATH = customPolicyPath;
  try {
    const base = {
      conversationId: 'conv-stop',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
    };

    // Failing test then edit without re-running test
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 2,
      toolCall: { name: 'run_command', args: { CommandLine: 'node --test' } },
      error: 'AssertionError: tax mismatch',
    });
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 3,
      toolCall: { name: 'edit_file', args: { Path: sampleFile } },
      error: '',
    });

    // First Stop fires continue once
    const stop1 = handleHookEvent('Stop', {
      ...base,
      hookEventName: 'Stop',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      continuationActive: false,
    });
    assert.equal(stop1.decision, 'continue');
    assert.match(stop1.reason, /AssertionError: tax mismatch/);

    // Continuation active MUST stop (hard infinite-loop prevention)
    const stopLoopGuard = handleHookEvent('Stop', {
      ...base,
      hookEventName: 'Stop',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      continuationActive: true,
    });
    assert.equal(stopLoopGuard.decision, 'stop');

    // Passing test clears activeErrors and editsSinceLastPass -> Stop allows stopping
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 5,
      toolCall: { name: 'run_command', args: { CommandLine: 'node --test' } },
      error: '',
    });
    const stopAfterPass = handleHookEvent('Stop', {
      ...base,
      hookEventName: 'Stop',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      continuationActive: false,
    });
    assert.equal(stopAfterPass.decision, 'stop');
  } finally {
    if (prevEnv === undefined) delete process.env.AGY_COMPACT_POLICY_PATH;
    else process.env.AGY_COMPACT_POLICY_PATH = prevEnv;
    rmSync(root, { recursive: true, force: true });
  }
});

test('PreToolUse read_file budget guard: opt-in only, caps unbounded large files via structured JSON args', () => {
  const { root, artDir, transcriptPath } = makeTempEnv();
  const bigFile = join(root, 'big.log');
  writeFileSync(bigFile, 'x'.repeat(40000), 'utf8');

  const prevEnv = process.env.AGY_COMPACT_POLICY_PATH;
  const customPolicyPath = join(root, 'policy-optin.json');
  try {
    const base = {
      conversationId: 'conv-readguard',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
    };

    // Default policy has readBudgetGuard=false -> untouched
    const offRes = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: bigFile } },
    });
    assert.deepEqual(offRes, { decision: 'allow' });

    // Enable readBudgetGuard=true via policy override
    writeFileSync(customPolicyPath, JSON.stringify({ layers: { readBudgetGuard: true } }), 'utf8');
    process.env.AGY_COMPACT_POLICY_PATH = customPolicyPath;

    const capped = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: bigFile } },
    });
    assert.equal(capped.decision, 'allow');
    assert.deepEqual(capped.overwrite, { StartLine: 1, EndLine: 220 });

    // Already bounded read_file MUST NOT be overwritten
    const bounded = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: bigFile, StartLine: 50, EndLine: 120 } },
    });
    assert.deepEqual(bounded, { decision: 'allow' });
  } finally {
    if (prevEnv === undefined) delete process.env.AGY_COMPACT_POLICY_PATH;
    else process.env.AGY_COMPACT_POLICY_PATH = prevEnv;
    rmSync(root, { recursive: true, force: true });
  }
});
