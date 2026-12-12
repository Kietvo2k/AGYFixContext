/**
 * @fileoverview Builds the bounded one-shot Post-Compaction Rehydration Packet
 * using user-customizable Markdown templates and fresh on-disk file snippets.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { loadTemplate } from './policy-loader.mjs';

const FALLBACK_REHYDRATION_TEMPLATE = `[COMPACT-KIT REHYDRATION — Checkpoint #{{CHECKPOINT_STEP}}]
Context was just compacted. Treat the deterministic ground truth below as authoritative over any vague summary wording:

{{GOAL_CONTRACT}}
{{ACTIVE_ERRORS}}
{{ACTIVE_FILES}}
Full lossless ledger on disk: {{LEDGER_PATH}}
Resume directly toward the Primary Goal without violating any Pinned Constraint.`;

const FALLBACK_GOAL_TEMPLATE = `## Pinned Goal & Hard Constraints (Verbatim)
- Primary Goal: {{PRIMARY_GOAL}}
{{CONSTRAINTS_LIST}}
{{CUSTOM_RULES_LIST}}`;

function readBoundedSnippet(filePath, lineHint, maxLines) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const content = readFileSync(filePath, 'utf8');
    // Skip likely binary content
    if (content.includes('\u0000')) return null;

    const lines = content.split(/\r?\n/);
    const total = lines.length;
    if (total === 0) return null;

    let start = 1;
    let end = Math.min(total, maxLines);
    if (typeof lineHint === 'number' && lineHint > 1 && total > maxLines) {
      const half = Math.floor(maxLines / 2);
      start = Math.max(1, lineHint - half);
      end = Math.min(total, start + maxLines - 1);
      if (end - start + 1 < maxLines) {
        start = Math.max(1, end - maxLines + 1);
      }
    }

    const numbered = [];
    for (let ln = start; ln <= end; ln += 1) {
      numbered.push(`L${ln}: ${lines[ln - 1]}`);
    }
    return {
      startLine: start,
      endLine: end,
      totalLines: total,
      text: numbered.join('\n'),
    };
  } catch {
    return null;
  }
}

function renderGoalSection(state, policy, policyDir) {
  if (!policy.rehydration.includePinnedGoal) return '';
  const goal = state.goalContract?.primaryGoal || '';
  const constraints = Array.isArray(state.goalContract?.constraints) ? state.goalContract.constraints : [];
  const customRules = Array.isArray(policy.goalAnchor?.customStandingRules) ? policy.goalAnchor.customStandingRules : [];
  if (!goal && constraints.length === 0 && customRules.length === 0) return '';

  const tpl = loadTemplate('goal-contract.md', policyDir, FALLBACK_GOAL_TEMPLATE);
  const constraintsBlock = constraints.length
    ? constraints.map((c, idx) => `- Constraint ${idx + 1}: ${c}`).join('\n')
    : '- Constraints: (none extracted)';
  const customBlock = customRules.length
    ? customRules.map((r) => `- Standing Rule: ${r}`).join('\n')
    : '';

  return tpl
    .replace('{{PRIMARY_GOAL}}', goal || '(not captured)')
    .replace('{{CONSTRAINTS_LIST}}', constraintsBlock)
    .replace('{{CUSTOM_RULES_LIST}}', customBlock)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderErrorsSection(state, policy) {
  if (!policy.rehydration.includeActiveErrors) return '';
  const errs = Array.isArray(state.activeErrors) ? state.activeErrors : [];
  if (errs.length === 0) return '';
  const lines = ['## Active Unresolved Errors (Verbatim)'];
  for (const e of errs) {
    lines.push(`- [step ${e.stepIdx}] \`${e.command}\` -> ${e.error}`);
  }
  return lines.join('\n');
}

function renderActiveFilesSection(state, policy, remainingChars) {
  const files = Array.isArray(state.activeFiles) ? state.activeFiles : [];
  const maxFiles = Number(policy.rehydration.maxActiveFiles || 5);
  const maxLines = Number(policy.rehydration.maxSnippetLinesPerFile || 55);
  if (files.length === 0 || remainingChars < 200) return '';

  // Prioritize edited/written files over read-only files, then recency
  const ranked = [...files].sort((a, b) => {
    const aEdit = a.lastAction === 'edit_file' || a.lastAction === 'write_file' ? 1 : 0;
    const bEdit = b.lastAction === 'edit_file' || b.lastAction === 'write_file' ? 1 : 0;
    if (aEdit !== bEdit) return bEdit - aEdit;
    return (b.lastStepIdx || 0) - (a.lastStepIdx || 0);
  });

  const sections = ['## Active Files (Fresh from Disk)'];
  let used = sections[0].length;
  let included = 0;

  for (const item of ranked) {
    if (included >= maxFiles) break;
    const snippet = readBoundedSnippet(item.path, item.lineHint, maxLines);
    const header = `### ${item.path} (${item.lastAction}, step ${item.lastStepIdx}${snippet ? `, L${snippet.startLine}-L${snippet.endLine}/${snippet.totalLines}` : ''})`;
    const body = snippet ? `\n\`\`\`\n${snippet.text}\n\`\`\`` : '\n(file missing or binary)';
    const block = `${header}${body}`;

    if (used + block.length + 2 > remainingChars) {
      // Include path-only index so model still knows the exact active path
      if (used + header.length + 2 <= remainingChars) {
        sections.push(header);
        used += header.length + 2;
        included += 1;
      }
      continue;
    }

    sections.push(block);
    used += block.length + 2;
    included += 1;
  }

  return included > 0 ? sections.join('\n\n') : '';
}

/**
 * Composes the bounded rehydration message strictly within `maxTotalChars`.
 * Guarantees Primary Goal, Hard Constraints, and Active Errors are preserved before file snippets.
 */
export function buildRehydrationPacket({ state, checkpointStep, ledgerPath, policy, policyDir }) {
  const maxTotalChars = Number(policy.rehydration.maxTotalChars || 8800);
  const goalSection = renderGoalSection(state, policy, policyDir);
  const errorSection = renderErrorsSection(state, policy);
  const tpl = loadTemplate('rehydration.md', policyDir, FALLBACK_REHYDRATION_TEMPLATE);

  const staticOverhead = tpl.length + String(checkpointStep).length + String(ledgerPath).length + goalSection.length + errorSection.length + 32;
  const remainingForFiles = Math.max(0, maxTotalChars - staticOverhead);
  const filesSection = renderActiveFilesSection(state, policy, remainingForFiles);

  let rendered = tpl
    .replace('{{CHECKPOINT_STEP}}', String(checkpointStep))
    .replace('{{GOAL_CONTRACT}}', goalSection)
    .replace('{{ACTIVE_ERRORS}}', errorSection)
    .replace('{{ACTIVE_FILES}}', filesSection)
    .replace('{{LEDGER_PATH}}', ledgerPath)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (rendered.length > maxTotalChars) {
    rendered = `${rendered.slice(0, maxTotalChars - 40)}\n...[truncated to budget]`;
  }
  return rendered;
}
