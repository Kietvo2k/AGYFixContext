/**
 * @fileoverview Extracts and maintains an immutable Primary Goal + Hard Constraints contract
 * to prevent workflow drift across long sessions and context compactions.
 */

function stripControlSlashPrefix(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  if (/^\/(compact|plan|goal|boost|grill-me)\b/i.test(trimmed)) {
    return trimmed.replace(/^\/[a-z_-]+\s*/i, '').trim();
  }
  if (/^\/[a-z_-]+$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function compilePatterns(rawPatterns) {
  const compiled = [];
  for (const pat of Array.isArray(rawPatterns) ? rawPatterns : []) {
    try {
      compiled.push(new RegExp(pat, 'i'));
    } catch {
      // skip invalid user regex safely
    }
  }
  return compiled;
}

function normalizeForDedup(str) {
  return String(str || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Updates `state.goalContract` in-place from incoming `lastUserInput`.
 * Primary Goal is pinned once and never overwritten by compaction prose.
 *
 * @param {object} state
 * @param {string} lastUserInput
 * @param {number} stepIdx
 * @param {object} goalPolicy
 * @returns {{ updated: boolean }}
 */
export function updateGoalContract(state, lastUserInput, stepIdx, goalPolicy) {
  if (!goalPolicy || !goalPolicy.enabled) return { updated: false };
  const cleaned = stripControlSlashPrefix(lastUserInput);
  if (!cleaned) return { updated: false };

  let updated = false;
  const maxGoalChars = Number(goalPolicy.maxPrimaryGoalChars || 900);
  const maxConstraints = Number(goalPolicy.maxConstraints || 10);
  const maxConstraintChars = Number(goalPolicy.maxConstraintChars || 240);

  // Explicit goal override directive (if user intentionally pivots task)
  const explicitGoalMatch = cleaned.match(/^(?:RESET_GOAL|GOAL)\s*:\s*([\s\S]+)/i);
  if (explicitGoalMatch && explicitGoalMatch[1].trim()) {
    state.goalContract.primaryGoal = explicitGoalMatch[1].trim().slice(0, maxGoalChars);
    state.goalContract.pinnedAtStep = stepIdx;
    updated = true;
  } else if (!state.goalContract.primaryGoal && cleaned.length >= 8) {
    state.goalContract.primaryGoal = cleaned.slice(0, maxGoalChars);
    state.goalContract.pinnedAtStep = stepIdx;
    updated = true;
  }

  // Extract explicit & pattern-matched hard/negative constraints
  const patterns = compilePatterns(goalPolicy.pinPatterns);
  const existingSet = new Set(state.goalContract.constraints.map(normalizeForDedup));

  const chunks = cleaned
    .split(/\r?\n|(?<=[.!?;])\s+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((s) => s.length >= 10 && s.length <= maxConstraintChars * 2);

  for (const chunk of chunks) {
    if (state.goalContract.constraints.length >= maxConstraints) break;
    const isExplicit = /^(?:RULE|CONSTRAINT|NEVER|MUST|RÀNG BUỘC|CẤM)\s*:/i.test(chunk);
    const matchesPattern = isExplicit || patterns.some((re) => re.test(chunk));
    if (!matchesPattern) continue;

    const candidate = chunk.slice(0, maxConstraintChars);
    const key = normalizeForDedup(candidate);
    if (!key || existingSet.has(key)) continue;
    // Skip if identical to primaryGoal itself when primaryGoal is short
    if (key === normalizeForDedup(state.goalContract.primaryGoal)) continue;

    state.goalContract.constraints.push(candidate);
    existingSet.add(key);
    updated = true;
  }

  return { updated };
}
