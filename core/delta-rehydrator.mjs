/**
 * @fileoverview Diff-Aware Delta Rehydration Engine (v2.0).
 * Compares deterministic ledger ground truth (constraints, active errors, active files)
 * against the actual native CHECKPOINT text and injects ONLY missing items.
 * Returns `null` (0 tokens!) when the native checkpoint already preserved everything.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

function normalizeLower(s) {
  return String(s || '').toLowerCase();
}

/**
 * Extracts salient identifiers/values from a string (backticked tokens, UPPER_SNAKE, flags, numbers >= 2 digits).
 */
function extractSalientTokens(text) {
  const tokens = new Set();
  const str = String(text || '');
  for (const m of str.matchAll(/`([^`]{2,80})`/g)) {
    tokens.add(m[1].trim());
  }
  for (const m of str.matchAll(/\b[A-Z][A-Z0-9_]{3,}\b/g)) {
    tokens.add(m[0]);
  }
  for (const m of str.matchAll(/--[a-z][a-z0-9-]{2,}/g)) {
    tokens.add(m[0]);
  }
  for (const m of str.matchAll(/\b[a-z0-9-]+\.[a-z0-9.-]{2,}\b/gi)) {
    if (!/^\d+\.\d+$/.test(m[0])) tokens.add(m[0]);
  }
  return [...tokens];
}

function isConstraintCovered(constraint, ckptLower) {
  const tokens = extractSalientTokens(constraint);
  if (tokens.length > 0) {
    return tokens.every((t) => ckptLower.includes(t.toLowerCase()));
  }
  // Fallback: check key 40-char substring
  const probe = constraint.trim().slice(0, 48).toLowerCase();
  return probe.length > 0 && ckptLower.includes(probe);
}

function extractMissingJsonLines(content, ckptLower) {
  const lines = content.split(/\r?\n/);
  const missing = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const kv = raw.match(/^\s*"([^"]+)"\s*:\s*("([^"]*)"|(-?\d+(?:\.\d+)?)|true|false)/);
    if (!kv) continue;
    const key = kv[1];
    const rawVal = kv[3] !== undefined ? kv[3] : kv[2];
    const valStr = String(rawVal || '').trim();
    if (!valStr || valStr.length < 2) continue;
    const keyPresent = ckptLower.includes(key.toLowerCase());
    const valPresent = ckptLower.includes(valStr.toLowerCase());
    if (!valPresent || (!keyPresent && valStr.length <= 4)) {
      missing.push(`L${i + 1}: ${raw.trim()}`);
    }
  }
  return missing;
}

function extractMissingMarkdownLines(content, ckptLower) {
  const lines = content.split(/\r?\n/);
  const missing = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    const tokens = extractSalientTokens(raw);
    // Also capture numeric constants on colon-separated spec lines (e.g. "Token TTL: `42` minutes" or "Max batch: 64")
    const numMatches = [...raw.matchAll(/:\s*`?(\d{2,})`?/g)].map((m) => m[1]);
    const probes = [...new Set([...tokens, ...numMatches])];
    if (probes.length === 0) continue;
    const anyMissing = probes.some((p) => !ckptLower.includes(p.toLowerCase()));
    if (anyMissing) {
      missing.push(`L${i + 1}: ${raw}`);
    }
  }
  return missing;
}

function extractMissingCodeLines(content, ckptLower, wasEdited) {
  const lines = content.split(/\r?\n/);
  const missing = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    const isDecl = /^(?:export\s+)?(?:async\s+)?(?:function|const|class|type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(trimmed);
    const errMatch = trimmed.match(/['"`](ERR_[A-Z0-9_]+)['"`]/);
    if (isDecl) {
      const sym = isDecl[1];
      const numVal = trimmed.match(/=\s*(-?\d+(?:\.\d+)?)/)?.[1];
      const strVal = trimmed.match(/=\s*['"`]([^'"`]{2,60})['"`]/)?.[1];
      const missingSym = !ckptLower.includes(sym.toLowerCase());
      const missingNum = numVal && numVal.length >= 2 && !ckptLower.includes(numVal.toLowerCase());
      const missingStr = strVal && !ckptLower.includes(strVal.toLowerCase());
      if (missingSym || missingNum || missingStr || wasEdited) {
        missing.push(`L${i + 1}: ${trimmed}`);
      }
    } else if (errMatch && !ckptLower.includes(errMatch[1].toLowerCase())) {
      missing.push(`L${i + 1}: ${trimmed}`);
    }
  }
  return missing;
}

function inspectFileDelta(item, ckptLower, maxLines) {
  if (!item?.path || !existsSync(item.path)) return null;
  try {
    const st = statSync(item.path);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const content = readFileSync(item.path, 'utf8');
    if (content.includes('\u0000')) return null;

    const ext = extname(item.path).toLowerCase();
    const wasEdited = item.lastAction === 'edit_file' || item.lastAction === 'write_file';
    let missingLines = [];

    if (ext === '.json') {
      missingLines = extractMissingJsonLines(content, ckptLower);
    } else if (ext === '.md' || ext === '.txt') {
      missingLines = extractMissingMarkdownLines(content, ckptLower);
    } else {
      missingLines = extractMissingCodeLines(content, ckptLower, wasEdited);
    }

    if (missingLines.length === 0) return null;
    const clipped = missingLines.slice(0, maxLines);
    return {
      path: item.path,
      action: item.lastAction,
      lines: clipped,
      truncated: missingLines.length > clipped.length,
    };
  } catch {
    return null;
  }
}

/**
 * Builds a minimal Delta-Only Rehydration packet containing ONLY facts, constraints,
 * errors, or active-file anchors that were dropped by `checkpointText`.
 *
 * Returns `{ packet: string | null, stats: object }`.
 */
export function buildDeltaRehydrationPacket({
  state,
  checkpointStep,
  checkpointText,
  ledgerPath,
  policy,
}) {
  const ckptLower = normalizeLower(checkpointText);
  const maxChars = Number(policy.rehydration?.maxDeltaChars || 3600);
  const maxFiles = Number(policy.rehydration?.maxActiveFiles || 6);
  const maxLines = Math.min(30, Number(policy.rehydration?.maxSnippetLinesPerFile || 30));

  const sections = [];

  // 1. Missing Primary Goal & Pinned Constraints (and custom standing rules)
  const missingGoalLines = [];
  if (policy.rehydration?.includePinnedGoal !== false) {
    const primaryGoal = String(state.goalContract?.primaryGoal || '').trim();
    if (primaryGoal) {
      const goalProbe = primaryGoal.slice(0, 40).toLowerCase();
      if (!ckptLower.includes(goalProbe)) {
        const goalWords = primaryGoal.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
        const hitRatio = goalWords.length > 0
          ? goalWords.filter((w) => ckptLower.includes(w)).length / goalWords.length
          : 0;
        if (hitRatio < 0.6) {
          missingGoalLines.push(`- Primary Goal: ${primaryGoal}`);
        }
      }
    }
    for (const c of state.goalContract?.constraints || []) {
      if (!isConstraintCovered(c, ckptLower)) {
        missingGoalLines.push(`- ${c}`);
      }
    }
    for (const r of policy.goalAnchor?.customStandingRules || []) {
      if (!isConstraintCovered(r, ckptLower)) {
        missingGoalLines.push(`- ${r}`);
      }
    }
  }
  if (missingGoalLines.length > 0) {
    sections.push(`## Missing Pinned Goal & Constraints\n${missingGoalLines.join('\n')}`);
  }

  // 2. Missing active unresolved errors
  const missingErrors = [];
  if (policy.rehydration?.includeActiveErrors !== false) {
    for (const e of state.activeErrors || []) {
      const errProbe = String(e.error || '').slice(0, 40).toLowerCase();
      if (!errProbe || !ckptLower.includes(errProbe)) {
        missingErrors.push(e);
      }
    }
  }
  if (missingErrors.length > 0) {
    sections.push(
      `## Unresolved Errors Missing from Summary\n${missingErrors.map((e) => `- [step ${e.stepIdx}] \`${e.command}\` -> ${e.error}`).join('\n')}`
    );
  }

  // 3. Missing exact identifiers/values from active files
  const rankedFiles = [...(state.activeFiles || [])].sort((a, b) => {
    const aEdit = a.lastAction === 'edit_file' || a.lastAction === 'write_file' ? 1 : 0;
    const bEdit = b.lastAction === 'edit_file' || b.lastAction === 'write_file' ? 1 : 0;
    if (aEdit !== bEdit) return bEdit - aEdit;
    return (b.lastStepIdx || 0) - (a.lastStepIdx || 0);
  });

  const fileBlocks = [];
  let usedChars = sections.join('\n\n').length + 220;
  let inspectedCount = 0;

  for (const item of rankedFiles) {
    if (inspectedCount >= maxFiles) break;
    inspectedCount += 1;
    const delta = inspectFileDelta(item, ckptLower, maxLines);
    if (!delta) continue;
    const block = `### ${delta.path} (dropped from summary)\n\`\`\`\n${delta.lines.join('\n')}\n\`\`\``;
    if (usedChars + block.length + 2 > maxChars) continue;
    fileBlocks.push(block);
    usedChars += block.length + 2;
  }

  if (fileBlocks.length > 0) {
    sections.push(`## Exact Values/Symbols Dropped from Summary\n${fileBlocks.join('\n\n')}`);
  }

  const stats = {
    missingConstraintsCount: missingGoalLines.length,
    missingErrorsCount: missingErrors.length,
    missingFileBlocksCount: fileBlocks.length,
    checkpointTextLen: checkpointText.length,
  };

  // ZERO-INJECTION FAST PATH: native checkpoint preserved everything!
  if (sections.length === 0) {
    return { packet: null, stats };
  }

  let packet = [
    `[COMPACT-KIT DELTA — Checkpoint #${checkpointStep}]`,
    'Only details dropped by compaction are listed below (authoritative on-disk ground truth):',
    '',
    sections.join('\n\n'),
    '',
    `Ledger: ${ledgerPath}`,
  ].join('\n');

  if (packet.length > maxChars) {
    packet = `${packet.slice(0, maxChars - 32)}\n...[delta capped]`;
  }

  return { packet, stats };
}
