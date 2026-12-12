import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleHookEvent } from '../core/engine.mjs';
import { loadSessionState, resolveStateDir } from '../core/state-store.mjs';

test('v2.0 Delta Rehydration: injects 0 tokens when native CHECKPOINT already kept all facts, and injects ONLY dropped lines when partial', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-delta-'));
  try {
    const artDir = join(root, 'art');
    const transcriptPath = join(root, 'transcript.jsonl');
    const fullTranscriptPath = join(root, 'transcript_full.jsonl');
    const cfgPath = join(root, 'config.json');
    writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          surchargeBps: 135,
          maxBatch: 64,
          deadletterQueue: 'dlq.ledger.v3',
          cronSlot: '03:17 UTC',
        },
        null,
        2
      ),
      'utf8'
    );

    const base = {
      conversationId: 'conv-delta',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
    };

    // Pin constraint and read config.json
    handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 1,
      lastUserInput: 'Fix ledger. NEVER touch legacy-locked.mjs. Keep K9-HYDRA-7741.',
    });
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 2,
      toolCall: { name: 'read_file', args: { Path: cfgPath } },
      error: '',
    });

    // Case 1: Native CHECKPOINT #10 ALREADY contains every single key/value & constraint -> 0 tokens injected!
    const completeCkpt = {
      step_index: 10,
      type: 'CHECKPOINT',
      content: 'Summary: NEVER touch legacy-locked.mjs, K9-HYDRA-7741, surchargeBps 135, maxBatch 64, dlq.ledger.v3, 03:17 UTC.',
    };
    writeFileSync(transcriptPath, `${JSON.stringify({ step_index: 10, type: 'CHECKPOINT', content: 'truncated...' })}\n`, 'utf8');
    writeFileSync(fullTranscriptPath, `${JSON.stringify(completeCkpt)}\n`, 'utf8');

    const resComplete = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 11,
      lastUserInput: 'Continue',
    });
    assert.deepEqual(resComplete, {}, 'Must inject 0 tokens when native checkpoint already preserved all facts');
    const { state: s1 } = loadSessionState(resolveStateDir(base), 'conv-delta');
    assert.equal(s1.deltaSkips, 1);

    // Case 2: Native CHECKPOINT #25 DROPS dlq.ledger.v3 and 03:17 UTC -> injects ONLY those 2 dropped lines!
    const partialCkpt = {
      step_index: 25,
      type: 'CHECKPOINT',
      content: 'Summary: NEVER touch legacy-locked.mjs, K9-HYDRA-7741, surchargeBps 135, maxBatch 64.',
    };
    writeFileSync(transcriptPath, `${JSON.stringify(partialCkpt)}\n`, 'utf8');
    writeFileSync(fullTranscriptPath, `${JSON.stringify(partialCkpt)}\n`, 'utf8');

    const resPartial = handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 26,
      lastUserInput: 'Continue',
    });
    assert.equal(resPartial.injectSteps?.length, 1);
    const msg = resPartial.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /dlq\.ledger\.v3/);
    assert.match(msg, /03:17 UTC/);
    assert.doesNotMatch(msg, /surchargeBps/, 'Already-preserved keys must NOT be re-injected');
    assert.doesNotMatch(msg, /K9-HYDRA-7741/, 'Already-preserved constraints must NOT be re-injected');
    assert.ok(msg.length < 900, `Delta packet should be tiny, got ${msg.length} chars`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('v2.0 Duplicate-Read Blocker: blocks unchanged repeat reads, allows different ranges, mtime changes, edits, and post-checkpoint reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-ck-dedup-'));
  try {
    const artDir = join(root, 'art');
    const transcriptPath = join(root, 'transcript.jsonl');
    const filePath = join(root, 'service.mjs');
    writeFileSync(filePath, `${'export const line = "payload";\n'.repeat(120)}`, 'utf8');

    const base = {
      conversationId: 'conv-dedup',
      cwd: root,
      artifactDirectoryPath: artDir,
      transcriptPath,
    };

    // 1. First read_file (L1-50) -> allowed
    const pre1 = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 1, EndLine: 50 } },
    });
    assert.deepEqual(pre1, { decision: 'allow' });
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 3,
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 1, EndLine: 50 } },
      error: '',
    });

    // 2. Exact repeat or sub-range (L10-40) -> DENIED to save tokens
    const preDup = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 10, EndLine: 40 } },
    });
    assert.equal(preDup.decision, 'deny');
    assert.match(preDup.reason, /Compact-Kit Cost Guard/);

    // 3. Different range (L51-100) -> ALLOWED
    const preOther = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 51, EndLine: 100 } },
    });
    assert.deepEqual(preOther, { decision: 'allow' });

    // 4. File mtime changes on disk -> repeat read (L1-50) ALLOWED again
    const future = new Date(Date.now() + 5000);
    utimesSync(filePath, future, future);
    const preAfterTouch = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 1, EndLine: 50 } },
    });
    assert.deepEqual(preAfterTouch, { decision: 'allow' });

    // Record read again, then simulate CHECKPOINT -> readLedger resets -> ALLOWED
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 8,
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 1, EndLine: 50 } },
      error: '',
    });
    writeFileSync(transcriptPath, `${JSON.stringify({ step_index: 30, type: 'CHECKPOINT', content: 'short' })}\n`, 'utf8');
    handleHookEvent('PreInvocation', {
      ...base,
      hookEventName: 'PreInvocation',
      initialNumSteps: 31,
      lastUserInput: 'Continue',
    });
    const preAfterCkpt = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: filePath, StartLine: 1, EndLine: 50 } },
    });
    assert.deepEqual(preAfterCkpt, { decision: 'allow' });

    // 5. Regression: unbounded read of >40KB file (subject to agy 46KB truncation) MUST NOT block tail reads!
    const hugePath = join(root, 'huge-48kb.log');
    writeFileSync(hugePath, `${'{"msg":"telemetry row payload padding 1234567890"}\n'.repeat(1000)}`, 'utf8');
    handleHookEvent('PostToolUse', {
      ...base,
      hookEventName: 'PostToolUse',
      stepIdx: 35,
      toolCall: { name: 'read_file', args: { Path: hugePath } },
      error: '',
    });
    const preTail = handleHookEvent('PreToolUse', {
      ...base,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: hugePath, StartLine: 245, EndLine: 263 } },
    });
    assert.deepEqual(preTail, { decision: 'allow' }, 'Must never block tail read of >40KB truncated file');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
