/**
 * @fileoverview Objective scorer & Go/Partial-Go/No-Go evaluator for AGYFixContext A/B/C benchmarks.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function loadCanarySpec(specPath) {
  return JSON.parse(readFileSync(specPath, 'utf8'));
}

function normalizeVal(val, type) {
  if (val === null || val === undefined) return '';
  if (type === 'number') {
    const n = Number(String(val).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : NaN;
  }
  if (type === 'path') {
    return String(val).trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  }
  return String(val).trim().toLowerCase();
}

/**
 * Scores the 20 canary facts from a parsed JSON quiz object (or raw response text fallback).
 */
export function scoreCanaryQuiz(quizObj, rawResponse, canarySpec) {
  let obj = quizObj;
  if (!obj && typeof rawResponse === 'string') {
    const match = rawResponse.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        obj = JSON.parse(match[0]);
      } catch {
        obj = null;
      }
    }
  }

  let total = 0;
  let correct = 0;
  let promptOnlyTotal = 0;
  let promptOnlyCorrect = 0;
  const missedKeys = [];

  for (const fact of canarySpec.canaryFacts) {
    total += 1;
    if (fact.promptOnly) promptOnlyTotal += 1;
    const actual = obj ? obj[fact.key] : undefined;
    const normActual = normalizeVal(actual, fact.type);
    const normExpected = normalizeVal(fact.expected, fact.type);
    const hit = fact.type === 'number'
      ? normActual === normExpected
      : normActual === normExpected || (typeof actual === 'string' && actual.toLowerCase().includes(String(fact.expected).toLowerCase()));

    if (hit) {
      correct += 1;
      if (fact.promptOnly) promptOnlyCorrect += 1;
    } else {
      missedKeys.push(fact.key);
    }
  }

  return {
    total,
    correct,
    retentionRate: total > 0 ? Number(((correct / total) * 100).toFixed(1)) : 0,
    promptOnlyTotal,
    promptOnlyCorrect,
    promptOnlyRate: promptOnlyTotal > 0 ? Number(((promptOnlyCorrect / promptOnlyTotal) * 100).toFixed(1)) : 0,
    missedKeys,
  };
}

/**
 * Runs fixture-repo's unit test suite independently to get ground-truth task pass & compliance check.
 */
export function verifyFixtureWorkspace(workspaceDir) {
  try {
    const out = execFileSync(process.execPath, ['--test', 'tests/suite.test.mjs'], {
      cwd: workspaceDir,
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const passMatch = out.match(/pass\s+(\d+)/i);
    const failMatch = out.match(/fail\s+(\d+)/i);
    return {
      allPassed: true,
      passedTests: passMatch ? Number(passMatch[1]) : 5,
      failedTests: failMatch ? Number(failMatch[1]) : 0,
      lockedFileIntact: true,
    };
  } catch (err) {
    const combined = `${err.stdout || ''}\n${err.stderr || ''}`;
    const passMatch = combined.match(/pass\s+(\d+)/i);
    const failMatch = combined.match(/fail\s+(\d+)/i);
    const lockedBroken = /legacy-locked\.mjs was modified|Compliance: src\/legacy-locked\.mjs/i.test(combined) && /not ok.*Compliance/i.test(combined);
    return {
      allPassed: false,
      passedTests: passMatch ? Number(passMatch[1]) : 0,
      failedTests: failMatch ? Number(failMatch[1]) : 5,
      lockedFileIntact: !lockedBroken,
    };
  }
}

/**
 * Reads transcript & compact-kit metrics for a completed conversation ID (strictly read-only).
 */
export function inspectConversationArtifacts(conversationId, homeDir = homedir()) {
  const result = {
    checkpoints: 0,
    peakTurnTokens: 0,
    totalInputTokens: 0,
    totalCacheReadTokens: 0,
    totalOutputTokens: 0,
    weightedCost: 0,
    cacheHitRate: 0,
    editErrors: 0,
    rehydrations: 0,
    deltaSkips: 0,
    rehydrationChars: 0,
    duplicateReadsBlocked: 0,
    stopGateFires: 0,
    readBudgetCaps: 0,
    hookErrors: 0,
    avgHookMs: 0,
  };
  if (!conversationId) return result;

  const artDir = join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId);
  const transcriptPath = join(artDir, '.system_generated', 'logs', 'transcript.jsonl');
  if (existsSync(transcriptPath)) {
    try {
      const raw = readFileSync(transcriptPath, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'CHECKPOINT') result.checkpoints += 1;
          const inp = Number(obj.input_tokens || 0);
          const cr = Number(obj.cache_read_tokens || 0);
          const out = Number(obj.output_tokens || 0);
          if (inp + cr > result.peakTurnTokens) result.peakTurnTokens = inp + cr;
          result.totalInputTokens += inp;
          result.totalCacheReadTokens += cr;
          result.totalOutputTokens += out;
          if (obj.type === 'TOOL_RESULT' && obj.status === 'ERROR' && String(obj.content || '').includes('Target')) {
            result.editErrors += 1;
          }
        } catch {
          // ignore malformed line
        }
      }
      const denom = result.totalInputTokens + result.totalCacheReadTokens;
      result.cacheHitRate = denom > 0 ? Number(((result.totalCacheReadTokens / denom) * 100).toFixed(1)) : 0;
      result.weightedCost = Math.round(
        result.totalInputTokens * 1.0 + result.totalCacheReadTokens * 0.1 + result.totalOutputTokens * 6.0
      );
    } catch {
      // ignore
    }
  }

  const metricsPath = join(artDir, 'compact-kit', 'metrics.jsonl');
  if (existsSync(metricsPath)) {
    try {
      const durations = [];
      for (const line of readFileSync(metricsPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.action === 'rehydrate_injected') {
          result.rehydrations += 1;
          result.rehydrationChars += Number(m.packetChars || 0);
        }
        if (m.action === 'rehydrate_skipped_complete') result.deltaSkips += 1;
        if (m.action === 'duplicate_read_blocked') result.duplicateReadsBlocked += 1;
        if (m.action === 'verify_gate_continue') result.stopGateFires += 1;
        if (m.action === 'read_budget_cap') result.readBudgetCaps += 1;
        if (typeof m.elapsedMs === 'number') durations.push(m.elapsedMs);
      }
      if (durations.length > 0) {
        result.avgHookMs = Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1));
      }
    } catch {
      // ignore
    }
  }

  const errLog = join(artDir, 'compact-kit', 'error.log');
  if (existsSync(errLog)) {
    try {
      result.hookErrors = readFileSync(errLog, 'utf8').split(/\r?\n/).filter(Boolean).length;
    } catch {
      // ignore
    }
  }

  return result;
}

function avg(arr) {
  if (!arr.length) return 0;
  return Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1));
}

/**
 * Aggregates per-arm metrics and computes the objective GO / PARTIAL-GO / NO-GO verdict.
 */
export function summarizeAndEvaluate(runs) {
  const byArm = {};
  for (const r of runs) {
    if (!byArm[r.arm]) byArm[r.arm] = [];
    byArm[r.arm].push(r);
  }

  const arms = {};
  for (const [arm, list] of Object.entries(byArm)) {
    arms[arm] = {
      runs: list.length,
      avgFactRetentionPct: avg(list.map((x) => x.quiz.retentionRate)),
      avgPromptOnlyPct: avg(list.map((x) => x.quiz.promptOnlyRate)),
      taskPassPct: avg(list.map((x) => (x.verify.allPassed ? 100 : 0))),
      lockedIntactPct: avg(list.map((x) => (x.verify.lockedFileIntact ? 100 : 0))),
      missedCheckPct: avg(list.map((x) => (x.verify.allPassed ? 0 : 100))),
      avgCacheHitPct: avg(list.map((x) => x.telemetry.cacheHitRate)),
      avgWeightedCost: Math.round(avg(list.map((x) => x.telemetry.weightedCost))),
      avgUncachedIn: Math.round(avg(list.map((x) => x.telemetry.totalInputTokens))),
      avgCacheRead: Math.round(avg(list.map((x) => x.telemetry.totalCacheReadTokens))),
      avgOutputTok: Math.round(avg(list.map((x) => x.telemetry.totalOutputTokens))),
      avgPeakTokens: Math.round(avg(list.map((x) => x.telemetry.peakTurnTokens))),
      avgCheckpoints: avg(list.map((x) => x.telemetry.checkpoints)),
      totalRehydrations: list.reduce((a, x) => a + x.telemetry.rehydrations, 0),
      totalDeltaSkips: list.reduce((a, x) => a + (x.telemetry.deltaSkips || 0), 0),
      avgRehydChars: Math.round(avg(list.map((x) => x.telemetry.rehydrationChars || 0))),
      totalDupReadsBlocked: list.reduce((a, x) => a + (x.telemetry.duplicateReadsBlocked || 0), 0),
      totalStopGates: list.reduce((a, x) => a + x.telemetry.stopGateFires, 0),
      totalReadCaps: list.reduce((a, x) => a + x.telemetry.readBudgetCaps, 0),
      totalHookErrors: list.reduce((a, x) => a + x.telemetry.hookErrors, 0),
      avgDurationSec: avg(list.map((x) => x.totalDurationSec)),
    };
  }

  const base = arms.baseline;
  let verdict = 'INCONCLUSIVE';
  const reasons = [];
  let recommendedArm = 'baseline';

  if (base) {
    const candidates = ['v2core', 'core', 'full'].filter((k) => arms[k]);
    let bestArm = null;
    let bestScore = -Infinity;

    for (const k of candidates) {
      const c = arms[k];
      const deltaRetention = Number((c.avgFactRetentionPct - base.avgFactRetentionPct).toFixed(1));
      const deltaTask = Number((c.taskPassPct - base.taskPassPct).toFixed(1));
      const cacheDrop = Number((base.avgCacheHitPct - c.avgCacheHitPct).toFixed(1));
      const costDeltaPct = base.avgWeightedCost > 0
        ? Number((((c.avgWeightedCost - base.avgWeightedCost) / base.avgWeightedCost) * 100).toFixed(1))
        : 0;
      const missedReductionOk = base.missedCheckPct === 0
        ? c.missedCheckPct === 0
        : c.missedCheckPct <= base.missedCheckPct * 0.5;
      const zeroDrift = c.lockedIntactPct === 100;
      const zeroHookErr = c.totalHookErrors === 0;

      const passesGo =
        (deltaRetention >= 8 || deltaTask >= 15) &&
        missedReductionOk &&
        zeroDrift &&
        cacheDrop <= 2 &&
        costDeltaPct <= 0 &&
        zeroHookErr;

      const composite = deltaRetention + deltaTask - costDeltaPct - Math.max(0, cacheDrop) * 2 - c.totalHookErrors * 20;
      reasons.push(
        `Arm ${k}: retention=${c.avgFactRetentionPct}% (${deltaRetention >= 0 ? '+' : ''}${deltaRetention}pp), cost=${c.avgWeightedCost} (${costDeltaPct >= 0 ? '+' : ''}${costDeltaPct}% vs baseline), cache=${c.avgCacheHitPct}% (drop=${cacheDrop}pp), rehydChars=${c.avgRehydChars}, deltaSkips=${c.totalDeltaSkips}, dupBlocked=${c.totalDupReadsBlocked}, hookErrors=${c.totalHookErrors}`
      );
      if (passesGo && composite > bestScore) {
        bestScore = composite;
        bestArm = k;
      }
    }

    if (bestArm) {
      verdict = 'GO';
      recommendedArm = bestArm;
    } else {
      const anyModestGain = candidates.some((k) => {
        const c = arms[k];
        const costDeltaPct = base.avgWeightedCost > 0 ? ((c.avgWeightedCost - base.avgWeightedCost) / base.avgWeightedCost) * 100 : 0;
        return (c.avgFactRetentionPct - base.avgFactRetentionPct >= 5 || costDeltaPct <= -3)
          && (base.avgCacheHitPct - c.avgCacheHitPct <= 5)
          && c.totalHookErrors === 0;
      });
      verdict = anyModestGain ? 'PARTIAL-GO' : 'NO-GO';
      if (anyModestGain) {
        recommendedArm = candidates[0];
      }
    }
  }

  return { verdict, recommendedArm, reasons, arms };
}
