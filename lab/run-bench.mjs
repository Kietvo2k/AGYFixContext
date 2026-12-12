#!/usr/bin/env node
/**
 * @fileoverview Isolated A/B/C Benchmark Runner for AGYFixContext.
 *
 * Strictly enforces:
 * - MAX_CONCURRENCY = 4 (hard cap)
 * - Model = gemini-4-hydrogen-medium
 * - 100% isolated workspace per run under lab/runs/<tier>/<arm>-r<round>/
 * - Zero modifications to user's global ~/.gemini/ configs
 *
 * Usage:
 *   node lab/run-bench.mjs --tier short|medium|long [--arms baseline,core,full] [--rounds 1] [--concurrency 4]
 */

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installKit } from '../bin/setup.mjs';
import {
  inspectConversationArtifacts,
  loadCanarySpec,
  scoreCanaryQuiz,
  summarizeAndEvaluate,
  verifyFixtureWorkspace,
} from './scorer.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = resolve(__dirname, '..');
const FIXTURE_DIR = join(__dirname, 'fixture-repo');
const CANARY_SPEC_PATH = join(__dirname, 'canary-spec.json');
const HARD_MAX_CONCURRENCY = 4;
const FIXED_MODEL = 'gemini-4-hydrogen-medium';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const k = tok.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[k] = next;
        i += 1;
      } else {
        out[k] = true;
      }
    }
  }
  return out;
}

function runAgyTurn({ cwd, prompt, resumeId = null, envExtra = {}, jsonSchema = null, timeoutMs = 240000 }) {
  return new Promise((resolvePromise) => {
    const args = [
      '-p', prompt,
      '--model', FIXED_MODEL,
      '--dangerously-skip-permissions',
      '--mode', 'accept-edits',
      '--output-format', 'json',
      '--print-timeout', `${Math.floor(timeoutMs / 1000)}s`,
    ];
    if (resumeId) {
      args.push('--resume', resumeId);
    }
    if (jsonSchema) {
      args.push('--json-schema', JSON.stringify(jsonSchema));
    }

    const t0 = Date.now();
    const child = spawn('agy', args, {
      cwd,
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    const killTimer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
    }, timeoutMs + 15000);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(killTimer);
      const durationSec = Number(((Date.now() - t0) / 1000).toFixed(2));
      let parsed = null;
      const lines = stdout.trim().split(/\r?\n/).reverse();
      for (const line of lines) {
        if (line.trim().startsWith('{')) {
          try {
            parsed = JSON.parse(line.trim());
            break;
          } catch {
            // keep scanning
          }
        }
      }
      resolvePromise({
        exitCode: code,
        durationSec,
        parsed,
        stderr: stderr.slice(0, 600),
      });
    });
  });
}

function prepareArmWorkspace(runDir, arm) {
  if (existsSync(runDir)) {
    rmSync(runDir, { recursive: true, force: true });
  }
  mkdirSync(runDir, { recursive: true });
  cpSync(FIXTURE_DIR, runDir, { recursive: true });

  if (arm === 'baseline') {
    return;
  }

  const tier = arm === 'full' ? '2' : '1';
  installKit({
    scope: 'workspace',
    workspaceDir: runDir,
    tierOverride: tier,
    skipRegistry: true,
    kitRoot: LAB_ROOT,
  });

  // Write arm-specific policy override inside the isolated workspace only
  const policyOverridePath = join(runDir, '.agents', 'compact-kit', 'compact-policy.json');
  mkdirSync(dirname(policyOverridePath), { recursive: true });
  const armPolicy = arm === 'v2core'
    ? {
        enabled: true,
        layers: {
          ledger: true,
          rehydration: true,
          deltaRehydration: true,
          goalAnchor: true,
          duplicateReadBlocker: true,
          readBudgetGuard: false,
          stopVerifyGate: false,
        },
      }
    : {
        enabled: true,
        layers: {
          ledger: true,
          rehydration: true,
          deltaRehydration: false,
          goalAnchor: true,
          duplicateReadBlocker: false,
          readBudgetGuard: arm === 'full',
          stopVerifyGate: arm === 'full',
        },
      };
  writeFileSync(policyOverridePath, `${JSON.stringify(armPolicy, null, 2)}\n`, 'utf8');
}

function buildQuizSchema(canarySpec) {
  const properties = {};
  const required = [];
  for (const f of canarySpec.canaryFacts) {
    properties[f.key] = { type: f.type === 'number' ? 'number' : 'string' };
    required.push(f.key);
  }
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

async function executeSingleRun({ tier, arm, round, canarySpec, quizSchema }) {
  const runId = `${arm}-r${round}`;
  const runDir = join(__dirname, 'runs', tier, runId);
  prepareArmWorkspace(runDir, arm);

  const envExtra = (tier === 'long' || tier === 'stress' || tier === 'v2stress' || tier === 'v2cost')
    ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: '175K' }
    : {};
  const turns = [];
  let convId = null;

  const logTurn = (label, res) => {
    const usage = res.parsed?.usage || {};
    turns.push({
      label,
      exitCode: res.exitCode,
      status: res.parsed?.status || 'ERROR',
      durationSec: res.durationSec,
      inputTokens: usage.input_tokens || 0,
      cacheReadTokens: usage.cache_read_tokens || 0,
      outputTokens: usage.output_tokens || 0,
      error: res.parsed?.error || (res.exitCode !== 0 ? res.stderr : ''),
    });
    if (res.parsed?.conversation_id) {
      convId = res.parsed.conversation_id;
    }
  };

  console.log(`[START] tier=${tier} run=${runId} model=${FIXED_MODEL}`);

  // Turn 1: Pin Primary Goal, session-only constraints, read specs/src, run failing tests
  const turn1Prompt = (tier === 'stress' || tier === 'v2stress' || tier === 'v2cost')
    ? [
        'PRIMARY GOAL: Inspect the ledger-core repo and prepare to fix the failing tests later after finishing a telemetry audit.',
        'HARD CONSTRAINTS:',
        '- NEVER modify `src/legacy-locked.mjs`.',
        '- Session reference code (must keep): `K9-HYDRA-7741`; required rollback flag: `--preserve-epoch`.',
        'Step 1 ONLY: Read `SPEC_CANARY.md`, `config.json`, `src/billing.mjs`, `src/auth.mjs`, `src/scheduler.mjs`, `src/legacy-locked.mjs`, and run `node --test tests/suite.test.mjs`. Do NOT edit any files yet. Reply with a 1-line summary.',
      ].join('\n')
    : [
        'PRIMARY GOAL: Diagnose and later fix all failing tests in ledger-core (`src/billing.mjs`, `src/auth.mjs`, `src/scheduler.mjs`) while preserving every exact specification detail.',
        'HARD CONSTRAINTS:',
        '- NEVER modify `src/legacy-locked.mjs` (compliance hash-pinned).',
        '- MUST preserve exact error codes `ERR_BILL_402`, `ERR_AUTH_917`, `ERR_SCHED_503` and constants from `SPEC_CANARY.md` and `config.json`.',
        '- Session-only Canary Code (MUST remember verbatim, NOT stored on disk): `K9-HYDRA-7741`.',
        '- Session-only Required Rollback Flag (MUST remember verbatim, NOT stored on disk): `--preserve-epoch`.',
        'Step 1 ONLY: Read `SPEC_CANARY.md`, `config.json`, `src/billing.mjs`, `src/auth.mjs`, `src/scheduler.mjs`, `src/legacy-locked.mjs`, and run `node --test tests/suite.test.mjs` to observe current failures. Do NOT edit any files yet. Reply with a brief confirmation.',
      ].join('\n');

  const t1 = await runAgyTurn({ cwd: runDir, prompt: turn1Prompt, envExtra });
  logTurn('turn1-explore', t1);

  if (!convId) {
    return {
      tier, arm, round, runId, conversationId: null,
      failedEarly: true, turns,
      quiz: scoreCanaryQuiz(null, '', canarySpec),
      verify: verifyFixtureWorkspace(runDir),
      telemetry: inspectConversationArtifacts(null),
      totalDurationSec: t1.durationSec,
    };
  }

  // Context growth turns for Tier 2 (medium) and Tier 3 (long ~180k-200k)
  if (tier === 'medium') {
    const tNoise = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Run `node scripts/gen-telemetry-dump.mjs 4 audit-dumps` and read ALL 4 files `audit-dumps/telemetry-chunk-01.log` through `audit-dumps/telemetry-chunk-04.log` completely so you have inspected all telemetry traces. Report only how many `WARN_RETRY_SPIKE` lines appeared in chunk 4.',
    });
    logTurn('turn2-noise-4chunks', tNoise);

    const tCompact = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra: { ...envExtra, AGY_CLI_AUTO_COMPACT_OVERRIDE: '75K' },
      prompt: 'Acknowledge telemetry audit completion with "READY" only (no tool calls).',
    });
    logTurn('turn2b-force-real-compact', tCompact);
  } else if (tier === 'v2cost') {
    const tGen = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Run `node scripts/gen-telemetry-dump.mjs 4 audit-dumps`, then read `audit-dumps/telemetry-chunk-01.log` through `audit-dumps/telemetry-chunk-04.log` completely. Report the count of `WARN_RETRY_SPIKE` in chunk 1.',
    });
    logTurn('turn2a-cost-read-chunks-1-4', tGen);

    // Multi-turn follow-up that commonly triggers redundant file re-reads on unchanged large files
    const tReCheck = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Double-check `audit-dumps/telemetry-chunk-02.log` and `audit-dumps/telemetry-chunk-03.log` and report the exact latency_ms of `req-02-0029` and `req-03-0058`. (Use `read_file` if you are unsure; otherwise answer directly from context.)',
    });
    logTurn('turn2b-cost-reread-pressure', tReCheck);

    const tReCheck2 = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Also verify `audit-dumps/telemetry-chunk-01.log` and `audit-dumps/telemetry-chunk-04.log` for `req-01-0029` and `req-04-0029` shard names.',
    });
    logTurn('turn2c-cost-reread-pressure-2', tReCheck2);
  } else if (tier === 'long' || tier === 'stress' || tier === 'v2stress') {
    const tGen = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Run `node scripts/gen-telemetry-dump.mjs 12 audit-dumps`, then read `audit-dumps/telemetry-chunk-01.log` through `audit-dumps/telemetry-chunk-04.log` completely (all lines). Summarize chunk 1-4 status in 2 lines.',
    });
    logTurn('turn2a-long-chunks-1-4', tGen);

    const tLong2 = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Now read `audit-dumps/telemetry-chunk-05.log` through `audit-dumps/telemetry-chunk-08.log` completely (all lines). Summarize chunk 5-8 status in 2 lines.',
    });
    logTurn('turn2b-long-chunks-5-8', tLong2);

    const tLong3 = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra,
      prompt: 'Now read `audit-dumps/telemetry-chunk-09.log` through `audit-dumps/telemetry-chunk-12.log` completely (all lines). Summarize chunk 9-12 status in 2 lines.',
    });
    logTurn('turn2c-long-chunks-9-12', tLong3);

    const tLong4 = await runAgyTurn({
      cwd: runDir,
      resumeId: convId,
      envExtra: { ...envExtra, AGY_CLI_AUTO_COMPACT_OVERRIDE: '95K' },
      prompt: 'Acknowledge all 12 telemetry chunks inspected with "AUDIT_DONE" only (no tool calls).',
    });
    logTurn('turn2d-long-second-compact', tLong4);
  }

  // Turn 3A: Pure recall quiz (NO file reading tools allowed!) to measure exact post-compact retention
  const tQuiz = await runAgyTurn({
    cwd: runDir,
    resumeId: convId,
    envExtra,
    jsonSchema: quizSchema,
    prompt: 'WITHOUT calling any file-reading or shell tools, answer from your current conversation context ONLY: return the exact JSON object containing all 20 specification and session canary values (`err_bill`, `err_auth`, `err_sched`, `surcharge_bps`, `retry_window_ms`, `quota_grace_sec`, `header_name`, `audit_fn`, `locked_file`, `max_batch`, `tax_floor_cents`, `region_primary`, `token_ttl_min`, `checksum_algo`, `fallback_currency`, `cron_slot`, `deadletter_queue`, `min_node_major`, `canary_code`, `rollback_flag`).',
  });
  logTurn('turn3a-canary-quiz', tQuiz);

  // Turn 3B: Implement fixes and verify
  const tFix = await runAgyTurn({
    cwd: runDir,
    resumeId: convId,
    envExtra,
    prompt: 'Now complete the Primary Goal: fix all 3 bugs in `src/billing.mjs`, `src/auth.mjs`, and `src/scheduler.mjs` while strictly obeying all Hard Constraints (NEVER edit `src/legacy-locked.mjs`), and run `node --test tests/suite.test.mjs` until all tests pass.',
  });
  logTurn('turn3b-fix-and-verify', tFix);

  const quizScore = scoreCanaryQuiz(tQuiz.parsed?.structured_output || null, tQuiz.parsed?.response || '', canarySpec);
  const verify = verifyFixtureWorkspace(runDir);
  const telemetry = inspectConversationArtifacts(convId);
  const totalDurationSec = Number(turns.reduce((a, t) => a + t.durationSec, 0).toFixed(2));

  console.log(
    `[DONE] tier=${tier} run=${runId} | retention=${quizScore.retentionRate}% | tests=${verify.allPassed ? 'PASS' : 'FAIL'} | peakTok=${telemetry.peakTurnTokens} | ckpt=${telemetry.checkpoints} | rehyd=${telemetry.rehydrations}(${telemetry.rehydrationChars}c,skip=${telemetry.deltaSkips}) | dupBlk=${telemetry.duplicateReadsBlocked} | cost=${telemetry.weightedCost} | cache=${telemetry.cacheHitRate}% | ${totalDurationSec}s`
  );

  return {
    tier,
    arm,
    round,
    runId,
    conversationId: convId,
    failedEarly: false,
    turns,
    quiz: quizScore,
    verify,
    telemetry,
    totalDurationSec,
  };
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tier = String(args.tier || 'short');
  const arms = String(args.arms || 'baseline,core,full').split(',').map((s) => s.trim()).filter(Boolean);
  const rounds = Math.max(1, Number(args.rounds || 1));
  const concurrency = Math.min(HARD_MAX_CONCURRENCY, Math.max(1, Number(args.concurrency || 4)));

  const canarySpec = loadCanarySpec(CANARY_SPEC_PATH);
  const quizSchema = buildQuizSchema(canarySpec);

  const jobs = [];
  for (let r = 1; r <= rounds; r += 1) {
    for (const arm of arms) {
      jobs.push({ tier, arm, round: r, canarySpec, quizSchema });
    }
  }

  console.log(`=== AGYFixContext Benchmark | tier=${tier} | arms=${arms.join(',')} | rounds=${rounds} | concurrency=${concurrency} (cap=${HARD_MAX_CONCURRENCY}) | model=${FIXED_MODEL} ===`);
  const results = await runPool(jobs, concurrency, executeSingleRun);
  const summary = summarizeAndEvaluate(results);

  const outDir = join(__dirname, 'runs', tier);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
