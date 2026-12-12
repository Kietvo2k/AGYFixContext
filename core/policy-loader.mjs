/**
 * @fileoverview Loads and validates user-customizable Compact-Kit policy and templates.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const KIT_ROOT = resolve(__dirname, '..');

export const DEFAULT_POLICY = {
  $schemaVersion: 2,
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
  rehydration: {
    maxActiveFiles: 6,
    maxSnippetLinesPerFile: 55,
    maxTotalChars: 8800,
    maxDeltaChars: 3600,
    includeActiveErrors: true,
    includePinnedGoal: true,
    ignorePathPatterns: [
      'node_modules/',
      '.git/',
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'dist/',
      'build/',
      '.next/',
    ],
    priorityExtensions: [
      '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
      '.py', '.go', '.rs', '.json', '.md', '.sql',
    ],
  },
  goalAnchor: {
    enabled: true,
    maxPrimaryGoalChars: 900,
    maxConstraints: 10,
    maxConstraintChars: 240,
    pinPatterns: [
      '\\b(must|never|do not|don\'t|only|forbidden|strictly|required|cannot|immutable|preserve|exact)\\b',
      '(khong duoc|không được|bắt buộc|tuyệt đối|chỉ dùng|không sửa|giữ nguyên|ưu tiên|cấm)',
    ],
    customStandingRules: [],
  },
  duplicateReadBlocker: {
    maxTrackedFiles: 40,
    minFileBytesToBlock: 1024,
  },
  readBudgetGuard: {
    maxLineSpanPerRead: 260,
    autoCapUnboundedLargeFileBytes: 32768,
    defaultWindowLines: 220,
  },
  stopVerifyGate: {
    maxContinuationsPerTurn: 1,
    requireRetestAfterEditWhenErrorsOpen: true,
    minEditsBeforeCheck: 1,
  },
  circuitBreaker: {
    maxConsecutiveErrors: 3,
    cooldownMinutes: 30,
    hookTimeoutMs: 3500,
  },
  surfaceOverrides: {
    cli: { enabled: true },
    hub: { enabled: true },
    ide: { enabled: true },
    vscode: { enabled: true },
  },
};

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return structuredClone(base);
  }
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Infers Antigravity surface (`cli`, `hub`, `ide`, `vscode`) from hook payload paths.
 * @param {Record<string, unknown>} payload
 * @returns {'cli'|'hub'|'ide'|'vscode'}
 */
export function inferSurface(payload = {}) {
  const probe = `${payload.artifactDirectoryPath || ''} ${payload.transcriptPath || ''}`.replace(/\\/g, '/').toLowerCase();
  if (probe.includes('/antigravity-cli/')) return 'cli';
  if (probe.includes('/antigravity-ide/')) return 'ide';
  if (probe.includes('/antigravity/')) return 'hub';
  return 'cli';
}

/**
 * Resolves and loads policy JSON with precedence:
 * 1. `AGY_COMPACT_POLICY_PATH` env var
 * 2. `<cwd>/.agents/compact-kit/compact-policy.json`
 * 3. `<KIT_ROOT>/policy/compact-policy.json`
 * @param {string} [cwd]
 * @returns {{ policy: typeof DEFAULT_POLICY, policyDir: string, sourcePath: string }}
 */
export function loadPolicy(cwd = '') {
  const candidates = [];
  if (process.env.AGY_COMPACT_POLICY_PATH) {
    candidates.push(process.env.AGY_COMPACT_POLICY_PATH);
  }
  if (cwd) {
    candidates.push(join(cwd, '.agents', 'compact-kit', 'compact-policy.json'));
  }
  candidates.push(join(KIT_ROOT, 'policy', 'compact-policy.json'));

  for (const filePath of candidates) {
    if (!filePath || !existsSync(filePath)) continue;
    try {
      const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return {
        policy: deepMerge(DEFAULT_POLICY, parsed),
        policyDir: dirname(filePath),
        sourcePath: filePath,
      };
    } catch {
      // Fall through to next candidate or defaults
    }
  }
  return {
    policy: structuredClone(DEFAULT_POLICY),
    policyDir: join(KIT_ROOT, 'policy'),
    sourcePath: 'default',
  };
}

/**
 * Loads a customizable Markdown template from user policy dir or kit default dir.
 * @param {string} templateName
 * @param {string} policyDir
 * @param {string} fallback
 * @returns {string}
 */
export function loadTemplate(templateName, policyDir, fallback) {
  const candidates = [
    join(policyDir, 'templates', templateName),
    join(KIT_ROOT, 'policy', 'templates', templateName),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        return readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
      } catch {
        // try next
      }
    }
  }
  return fallback;
}
