/**
 * @fileoverview Unified CompactCore state machine for all Antigravity hook lifecycle events.
 * Strictly ToS-compliant: uses only official documented hook inputs/outputs.
 */

import { existsSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { updateGoalContract } from './goal-extractor.mjs';
import { inferSurface, loadPolicy } from './policy-loader.mjs';
import { buildRehydrationPacket } from './rehydrator.mjs';
import {
  appendMetric,
  loadSessionState,
  resolveStateDir,
  saveSessionState,
} from './state-store.mjs';
import { recoverFirstUserPrompt, scanTranscriptTail } from './transcript-scanner.mjs';

function isIgnoredPath(filePath, ignorePatterns) {
  const norm = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  if (!norm) return true;
  return (Array.isArray(ignorePatterns) ? ignorePatterns : []).some((p) =>
    norm.includes(String(p).toLowerCase())
  );
}

function upsertActiveFile(state, { path: filePath, action, stepIdx, lineHint }, policy) {
  if (!filePath || isIgnoredPath(filePath, policy.rehydration.ignorePathPatterns)) return;
  const normKey = filePath.replace(/\\/g, '/').toLowerCase();
  const ext = extname(normKey);
  const priorityList = policy.rehydration.priorityExtensions || [];
  if (priorityList.length > 0 && ext && !priorityList.includes(ext)) {
    // Still allow explicit writes/edits even on uncommon extensions
    if (action === 'read_file') return;
  }

  const existingIdx = state.activeFiles.findIndex(
    (f) => f.path.replace(/\\/g, '/').toLowerCase() === normKey
  );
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

  const cap = Math.max(8, Number(policy.rehydration.maxActiveFiles || 5) * 2);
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

  // Self-heal missing primary goal after state corruption from transcript head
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

      // Safe structured JSON read_file budget guard (strictly opt-in; never mutates shell strings)
      if (policy.layers.readBudgetGuard && toolName === 'read_file') {
        const filePath = typeof args.Path === 'string' ? args.Path : '';
        const hasBounds = args.StartLine != null || args.EndLine != null;
        if (filePath && !hasBounds && existsSync(filePath)) {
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
        if (toolName === 'write_file' || toolName === 'edit_file') {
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
          // Command succeeded: clear matching failure, and if verification command, clear editsSinceLastPass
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
          const packet = buildRehydrationPacket({
            state,
            checkpointStep: latestCheckpoint.stepIndex,
            ledgerPath: statePath,
            policy,
            policyDir,
          });
          state.lastRehydratedCheckpointStep = latestCheckpoint.stepIndex;
          state.rehydrationCount += 1;
          state.phase = 'REHYDRATED';
          dirty = true;

          appendMetric(stateDir, {
            event: 'PreInvocation',
            action: 'rehydrate_injected',
            surface,
            checkpointStep: latestCheckpoint.stepIndex,
            packetChars: packet.length,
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
                    checkpointStep: String(latestCheckpoint.stepIndex),
                  },
                },
              },
            ],
          };
        }
      }

      if (dirty) saveSessionState(statePath, state);
      break;
    }

    case 'Stop': {
      output = { decision: 'stop' };
      if (!policy.layers.stopVerifyGate) break;

      // Hard infinite-loop prevention: only ever fire once when fully idle on normal completion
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
