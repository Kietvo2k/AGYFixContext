/**
 * @fileoverview Unified CompactCore v2.0 state machine for all Antigravity hook lifecycle events.
 * Features:
 * - Deterministic State Ledger (PostToolUse, O(1) memory)
 * - Delta-Only Post-Compaction Rehydration (PreInvocation, 0 tokens when checkpoint is complete)
 * - Idempotent Duplicate-Read Blocker (PreToolUse on read_file, mtime & checkpoint-cycle safe)
 * - Optional read_file Budget Guard & Stop Verification Gate
 * Strictly ToS-compliant: uses only official documented hook inputs/outputs.
 */

import { existsSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { buildDeltaRehydrationPacket } from './delta-rehydrator.mjs';
import { updateGoalContract } from './goal-extractor.mjs';
import { inferSurface, loadPolicy } from './policy-loader.mjs';
import { buildRehydrationPacket } from './rehydrator.mjs';
import {
  appendMetric,
  loadSessionState,
  resolveStateDir,
  saveSessionState,
} from './state-store.mjs';
import {
  readCheckpointFullText,
  recoverFirstUserPrompt,
  scanTranscriptTail,
} from './transcript-scanner.mjs';

const UNBOUNDED_END = 999999;
const SAFE_UNTRUNCATED_READ_BYTES = 40960; // Below agy's 46,080-byte per-read truncation cap

function normFileKey(filePath) {
  return String(filePath || '').replace(/\\/g, '/').toLowerCase();
}

function isIgnoredPath(filePath, ignorePatterns) {
  const norm = normFileKey(filePath);
  if (!norm) return true;
  return (Array.isArray(ignorePatterns) ? ignorePatterns : []).some((p) =>
    norm.includes(String(p).toLowerCase())
  );
}

function getRequestedRange(args) {
  const start = typeof args?.StartLine === 'number' && args.StartLine >= 1 ? Math.floor(args.StartLine) : 1;
  const end = typeof args?.EndLine === 'number' && args.EndLine >= start ? Math.floor(args.EndLine) : UNBOUNDED_END;
  return [start, end];
}

function isRangeCovered(ranges, [reqStart, reqEnd]) {
  if (!Array.isArray(ranges)) return false;
  return ranges.some(([s, e]) => s <= reqStart && e >= reqEnd);
}

function recordReadRange(state, filePath, args, stepIdx, maxTracked = 40) {
  if (!filePath || !existsSync(filePath)) return;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return;
    const range = getRequestedRange(args);
    // CRITICAL: Never mark an unbounded read as covering the full file if file size
    // approaches agy's 46,080-byte per-read truncation limit (prevents false-positive blocks on tail reads).
    if (range[1] === UNBOUNDED_END && st.size > SAFE_UNTRUNCATED_READ_BYTES) {
      return;
    }
    const key = normFileKey(filePath);
    const ledger = state.readLedger && typeof state.readLedger === 'object' ? state.readLedger : {};
    const prev = ledger[key];

    if (prev && prev.mtimeMs === st.mtimeMs && prev.checkpointStep === state.lastRehydratedCheckpointStep) {
      if (!isRangeCovered(prev.ranges, range)) {
        prev.ranges.push(range);
        if (prev.ranges.length > 8) prev.ranges.shift();
      }
      prev.lastStepIdx = stepIdx;
    } else {
      ledger[key] = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        ranges: [range],
        checkpointStep: state.lastRehydratedCheckpointStep,
        lastStepIdx: stepIdx,
      };
    }

    const keys = Object.keys(ledger);
    if (keys.length > maxTracked) {
      keys.sort((a, b) => (ledger[a].lastStepIdx || 0) - (ledger[b].lastStepIdx || 0));
      for (let i = 0; i < keys.length - maxTracked; i += 1) {
        delete ledger[keys[i]];
      }
    }
    state.readLedger = ledger;
  } catch {
    // non-fatal
  }
}

function invalidateReadLedgerEntry(state, filePath) {
  if (!filePath || !state.readLedger) return;
  delete state.readLedger[normFileKey(filePath)];
}

function upsertActiveFile(state, { path: filePath, action, stepIdx, lineHint }, policy) {
  if (!filePath || isIgnoredPath(filePath, policy.rehydration.ignorePathPatterns)) return;
  const normKey = normFileKey(filePath);
  const ext = extname(normKey);
  const priorityList = policy.rehydration.priorityExtensions || [];
  if (priorityList.length > 0 && ext && !priorityList.includes(ext)) {
    if (action === 'read_file') return;
  }

  const existingIdx = state.activeFiles.findIndex((f) => normFileKey(f.path) === normKey);
  const prev = existingIdx >= 0 ? state.activeFiles[existingIdx] : null;
  const entry = {
    path: filePath,
    lastAction: action,
    lastStepIdx: stepIdx,
    lineHint: typeof lineHint === 'number' && lineHint > 0 ? lineHint : (prev?.lineHint || 1),
    editCount: (prev?.editCount || 0) + (action === 'edit_file' || action === 'write_file' ? 1 : 0),
  };

  if (existingIdx >= 0) {
    state.activeFiles.splice(existingIdx, 1);
  }
  state.activeFiles.unshift(entry);

  const cap = Math.max(8, Number(policy.rehydration.maxActiveFiles || 6) * 2);
  if (state.activeFiles.length > cap) {
    state.activeFiles.length = cap;
  }
}

function normalizeCommandSignature(cmd) {
  return String(cmd || '').trim().replace(/\s+/g, ' ').slice(0, 160);
}

function isLikelyVerificationCommand(cmd) {
  return /\b(test|pytest|jest|vitest|mocha|npm\s+run\s+(test|build|lint|check)|node\s+--test|cargo\s+test|go\s+test|tsc|eslint|mypy|ruff|dotnet\s+test)\b/i.test(
    String(cmd || '')
  );
}

/**
 * Main unified hook event dispatcher.
 * @param {string} eventName
 * @param {Record<string, any>} payload
 * @returns {Record<string, any>}
 */
export function handleHookEvent(eventName, payload = {}) {
  const startedAt = Date.now();
  const surface = inferSurface(payload);
  const { policy, policyDir } = loadPolicy(payload.cwd || '');

  const safeNoop = () => {
    if (eventName === 'PreToolUse') return { decision: 'allow' };
    if (eventName === 'Stop') return { decision: 'stop' };
    return {};
  };

  if (!policy.enabled) return safeNoop();
  if (policy.surfaceOverrides?.[surface]?.enabled === false) return safeNoop();

  const stateDir = resolveStateDir(payload);
  const conversationId = String(payload.conversationId || '');
  const { state, statePath } = loadSessionState(stateDir, conversationId);

  if (state.recoveredFromCorruption && !state.goalContract.primaryGoal && payload.transcriptPath) {
    const recoveredPrompt = recoverFirstUserPrompt(payload.transcriptPath);
    if (recoveredPrompt) {
      updateGoalContract(state, recoveredPrompt, 0, policy.goalAnchor);
    }
    state.recoveredFromCorruption = false;
  }

  let output = safeNoop();

  switch (eventName) {
    case 'SessionStart': {
      state.phase = 'TRACKING';
      if (payload.lastUserInput && policy.layers.goalAnchor) {
        updateGoalContract(state, payload.lastUserInput, 0, policy.goalAnchor);
      }
      saveSessionState(statePath, state);
      output = {};
      break;
    }

    case 'PreToolUse': {
      const toolName = payload.toolCall?.name || '';
      const args = payload.toolCall?.args || {};
      output = { decision: 'allow' };

      if (toolName !== 'read_file') break;
      const filePath = typeof args.Path === 'string' ? args.Path : '';
      if (!filePath || !existsSync(filePath)) break;

      // 1. Idempotent Duplicate-Read Blocker (v2.0 cost saver)
      if (policy.layers.duplicateReadBlocker && state.readLedger) {
        const key = normFileKey(filePath);
        const rec = state.readLedger[key];
        if (rec && rec.checkpointStep === state.lastRehydratedCheckpointStep) {
          try {
            const st = statSync(filePath);
            const minBytes = Number(policy.duplicateReadBlocker?.minFileBytesToBlock ?? 1024);
            const reqRange = getRequestedRange(args);
            // Safety: verify no new CHECKPOINT occurred since rec was recorded
            let staleDueToCompact = false;
            if (payload.transcriptPath) {
              const { latestCheckpoint } = scanTranscriptTail(payload.transcriptPath);
              if (latestCheckpoint && latestCheckpoint.stepIndex > state.lastRehydratedCheckpointStep) {
                staleDueToCompact = true;
              }
            }
            if (
              !staleDueToCompact &&
              st.isFile() &&
              st.size >= minBytes &&
              st.mtimeMs === rec.mtimeMs &&
              isRangeCovered(rec.ranges, reqRange)
            ) {
              state.duplicateReadsBlocked = Number(state.duplicateReadsBlocked || 0) + 1;
              saveSessionState(statePath, state);
              appendMetric(stateDir, {
                event: 'PreToolUse',
                action: 'duplicate_read_blocked',
                file: filePath,
                savedBytes: st.size,
                range: reqRange,
                elapsedMs: Date.now() - startedAt,
              });
              const rangeLabel = reqRange[1] === UNBOUNDED_END ? 'full file' : `L${reqRange[0]}-L${reqRange[1]}`;
              output = {
                decision: 'deny',
                reason: `[Compact-Kit Cost Guard] '${basename(filePath)}' (${rangeLabel}) is ALREADY loaded in your current context (step #${rec.lastStepIdx}) and unchanged on disk. Reuse the content already read instead of re-reading.`,
              };
              break;
            }
          } catch {
            // fail-open
          }
        }
      }

      // 2. Optional structured JSON read_file budget guard (off by default after v1 ablation)
      if (policy.layers.readBudgetGuard) {
        const hasBounds = args.StartLine != null || args.EndLine != null;
        if (!hasBounds) {
          try {
            const st = statSync(filePath);
            const limitBytes = Number(policy.readBudgetGuard.autoCapUnboundedLargeFileBytes || 32768);
            const winLines = Number(policy.readBudgetGuard.defaultWindowLines || 220);
            if (st.isFile() && st.size > limitBytes) {
              output = {
                decision: 'allow',
                overwrite: { StartLine: 1, EndLine: winLines },
              };
              appendMetric(stateDir, {
                event: 'PreToolUse',
                action: 'read_budget_cap',
                file: filePath,
                fileBytes: st.size,
                cappedEndLine: winLines,
              });
            }
          } catch {
            // fail-open
          }
        }
      }
      break;
    }

    case 'PostToolUse': {
      if (!policy.layers.ledger) {
        output = {};
        break;
      }
      const toolName = payload.toolCall?.name || '';
      const args = payload.toolCall?.args || {};
      const stepIdx = Number(payload.stepIdx ?? 0);
      const errStr = typeof payload.error === 'string' ? payload.error.trim() : '';

      if (toolName === 'read_file' || toolName === 'write_file' || toolName === 'edit_file') {
        const filePath = typeof args.Path === 'string' ? args.Path : '';
        const lineHint = typeof args.StartLine === 'number' ? args.StartLine : undefined;
        upsertActiveFile(state, { path: filePath, action: toolName, stepIdx, lineHint }, policy);

        if (toolName === 'read_file' && !errStr && policy.layers.duplicateReadBlocker) {
          recordReadRange(state, filePath, args, stepIdx, Number(policy.duplicateReadBlocker?.maxTrackedFiles || 40));
        } else if (toolName === 'write_file' || toolName === 'edit_file') {
          invalidateReadLedgerEntry(state, filePath);
          state.editsSinceLastPass += 1;
        }
      } else if (toolName === 'run_command') {
        const cmdSig = normalizeCommandSignature(args.CommandLine);
        if (errStr) {
          state.activeErrors = state.activeErrors.filter((e) => e.command !== cmdSig);
          state.activeErrors.unshift({
            command: cmdSig,
            error: errStr.slice(0, 320),
            stepIdx,
          });
          if (state.activeErrors.length > 5) state.activeErrors.length = 5;
        } else {
          const beforeCount = state.activeErrors.length;
          state.activeErrors = state.activeErrors.filter((e) => e.command !== cmdSig);
          if (beforeCount > state.activeErrors.length || isLikelyVerificationCommand(cmdSig)) {
            state.editsSinceLastPass = 0;
            state.lastVerifyPassStep = stepIdx;
          }
        }
      }

      if (state.phase === 'INIT') state.phase = 'TRACKING';
      saveSessionState(statePath, state);
      output = {};
      break;
    }

    case 'PreInvocation': {
      const stepIdx = Number(payload.initialNumSteps ?? 0);
      let dirty = false;

      if (policy.layers.goalAnchor && payload.lastUserInput) {
        const { updated } = updateGoalContract(state, payload.lastUserInput, stepIdx, policy.goalAnchor);
        if (updated) dirty = true;
      }

      if (policy.layers.rehydration && payload.transcriptPath) {
        const { latestCheckpoint, latestMetrics } = scanTranscriptTail(payload.transcriptPath);
        if (latestCheckpoint && latestCheckpoint.stepIndex > state.lastRehydratedCheckpointStep) {
          // Clear readLedger on every new compaction so post-compact reads are NEVER blocked
          state.readLedger = {};
          state.lastRehydratedCheckpointStep = latestCheckpoint.stepIndex;
          dirty = true;

          let packet = null;
          let mode = 'full';
          let deltaStats = null;

          if (policy.layers.deltaRehydration !== false) {
            mode = 'delta';
            const fullCkptText =
              readCheckpointFullText(payload.transcriptPath, latestCheckpoint.stepIndex) ||
              latestCheckpoint.contentPreview ||
              '';
            const deltaRes = buildDeltaRehydrationPacket({
              state,
              checkpointStep: latestCheckpoint.stepIndex,
              checkpointText: fullCkptText,
              ledgerPath: statePath,
              policy,
            });
            packet = deltaRes.packet;
            deltaStats = deltaRes.stats;
          } else {
            packet = buildRehydrationPacket({
              state,
              checkpointStep: latestCheckpoint.stepIndex,
              ledgerPath: statePath,
              policy,
              policyDir,
            });
          }

          if (!packet) {
            state.deltaSkips = Number(state.deltaSkips || 0) + 1;
            state.phase = 'TRACKING';
            appendMetric(stateDir, {
              event: 'PreInvocation',
              action: 'rehydrate_skipped_complete',
              mode,
              surface,
              checkpointStep: latestCheckpoint.stepIndex,
              deltaStats,
              elapsedMs: Date.now() - startedAt,
            });
            output = {};
          } else {
            state.rehydrationCount += 1;
            state.phase = 'REHYDRATED';
            appendMetric(stateDir, {
              event: 'PreInvocation',
              action: 'rehydrate_injected',
              mode,
              surface,
              checkpointStep: latestCheckpoint.stepIndex,
              packetChars: packet.length,
              deltaStats,
              activeFilesCount: state.activeFiles.length,
              activeErrorsCount: state.activeErrors.length,
              constraintsCount: state.goalContract.constraints.length,
              lastCacheReadTokens: latestMetrics?.cacheReadTokens ?? null,
              elapsedMs: Date.now() - startedAt,
            });

            output = {
              injectSteps: [
                {
                  systemMessage: {
                    systemMessage: packet,
                    metadata: {
                      source: 'agy-compact-kit',
                      mode,
                      checkpointStep: String(latestCheckpoint.stepIndex),
                    },
                  },
                },
              ],
            };
          }
        }
      }

      if (dirty) saveSessionState(statePath, state);
      break;
    }

    case 'Stop': {
      output = { decision: 'stop' };
      if (!policy.layers.stopVerifyGate) break;

      const continuationActive = Boolean(payload.continuationActive);
      const fullyIdle = payload.fullyIdle !== false;
      const reason = String(payload.terminationReason || '');
      if (continuationActive || !fullyIdle || reason !== 'NO_TOOL_CALL') break;

      const minEdits = Number(policy.stopVerifyGate.minEditsBeforeCheck || 1);
      const requireRetest = policy.stopVerifyGate.requireRetestAfterEditWhenErrorsOpen !== false;
      const hasUnverifiedFix = requireRetest && state.activeErrors.length > 0 && state.editsSinceLastPass >= minEdits;
      const fireKey = `${state.lastRehydratedCheckpointStep}:${state.editsSinceLastPass}:${state.activeErrors.map((e) => e.stepIdx).join(',')}`;

      if (hasUnverifiedFix && state.stopGateLastFiredKey !== fireKey) {
        state.stopGateLastFiredKey = fireKey;
        state.stopGateCount += 1;
        state.phase = 'VERIFY_PENDING';
        saveSessionState(statePath, state);

        const errSummary = state.activeErrors
          .slice(0, 2)
          .map((e) => `\`${e.command}\` (${e.error})`)
          .join('; ');
        const goalHint = state.goalContract.primaryGoal
          ? ` Primary Goal: "${state.goalContract.primaryGoal.slice(0, 240)}".`
          : '';

        appendMetric(stateDir, {
          event: 'Stop',
          action: 'verify_gate_continue',
          surface,
          openErrors: state.activeErrors.length,
          editsSinceLastPass: state.editsSinceLastPass,
          elapsedMs: Date.now() - startedAt,
        });

        output = {
          decision: 'continue',
          reason: `[Compact-Kit Verification Gate] You edited files after unresolved failure(s): ${errSummary}. Re-run verification to confirm all checks pass and no pinned constraints were missed before stopping.${goalHint}`,
        };
      }
      break;
    }

    default:
      output = safeNoop();
  }

  return output;
}
