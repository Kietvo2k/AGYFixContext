#!/usr/bin/env node
/**
 * @fileoverview Multi-surface detector, version-drift checker, safe UTF-8 no-BOM installer,
 * doctor self-test, rollback, and clean uninstaller for agy-compact-kit.
 *
 * Commands:
 *   node bin/setup.mjs detect [--json] [--home-override <dir>]
 *   node bin/setup.mjs check-updates [--offline] [--json] [--home-override <dir>]
 *   node bin/setup.mjs install --scope workspace|global [--workspace <dir>] [--home-override <dir>] [--tier auto|0|1|2] [--dry-run]
 *   node bin/setup.mjs doctor [--scope workspace|global] [--workspace <dir>] [--home-override <dir>]
 *   node bin/setup.mjs rollback [--scope workspace|global] [--workspace <dir>] [--home-override <dir>]
 *   node bin/setup.mjs uninstall [--scope workspace|global] [--workspace <dir>] [--home-override <dir>]
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareSemver,
  detectAllSurfaces,
  fetchOfficialReleases,
} from './surface-detector.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const KIT_ROOT = resolve(__dirname, '..');
const HOOK_KEY = 'agy-compact-kit';
const RULE_FILENAME = 'compact-kit-contract.md';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq >= 0) {
        args[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          args[key] = next;
          i += 1;
        } else {
          args[key] = true;
        }
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function writeUtf8NoBom(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const buf = Buffer.from(String(content).replace(/^\uFEFF/, ''), 'utf8');
  writeFileSync(filePath, buf);
}

function hasUtf8Bom(filePath) {
  if (!existsSync(filePath)) return false;
  const buf = readFileSync(filePath);
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

export function resolveTargets({ scope = 'workspace', workspaceDir = process.cwd(), homeDir = homedir() }) {
  if (scope === 'global') {
    const configDir = join(homeDir, '.gemini', 'config');
    return {
      scope: 'global',
      hooksPath: join(configDir, 'hooks.json'),
      rulesDir: join(configDir, 'rules'),
      rulePath: join(configDir, 'rules', RULE_FILENAME),
      manifestPath: join(configDir, 'compact-kit-manifest.json'),
    };
  }
  const agentsDir = join(resolve(workspaceDir), '.agents');
  return {
    scope: 'workspace',
    hooksPath: join(agentsDir, 'hooks.json'),
    rulesDir: join(agentsDir, 'rules'),
    rulePath: join(agentsDir, 'rules', RULE_FILENAME),
    manifestPath: join(agentsDir, 'compact-kit-manifest.json'),
  };
}

/**
 * Builds the `agy-compact-kit` hooks.json entry for a given capability tier.
 * Uses forward-slash paths with zero quotes to stay compatible with older Windows App versions.
 */
export function buildHooksEntry(tier, kitRoot = KIT_ROOT) {
  const entryScript = join(kitRoot, 'core', 'hook-entry.mjs').replace(/\\/g, '/');
  const cmd = (eventName) => ({
    type: 'command',
    command: `node ${entryScript} ${eventName}`,
    timeout: 5,
  });

  if (tier <= 0) return null;

  const entry = {
    SessionStart: [cmd('SessionStart')],
    PreToolUse: [
      {
        matcher: 'read_file',
        hooks: [cmd('PreToolUse')],
      },
    ],
    PostToolUse: [
      {
        matcher: 'read_file|write_file|edit_file|run_command',
        hooks: [cmd('PostToolUse')],
      },
    ],
    PreInvocation: [cmd('PreInvocation')],
  };

  if (tier >= 2) {
    entry.Stop = [cmd('Stop')];
  }

  return entry;
}

export function installKit({
  scope = 'workspace',
  workspaceDir = process.cwd(),
  homeDir = homedir(),
  tierOverride = 'auto',
  dryRun = false,
  skipRegistry = false,
  kitRoot = KIT_ROOT,
}) {
  const detection = detectAllSurfaces({ homeDir, skipRegistry });
  const tier = tierOverride === 'auto' ? detection.recommendedTier : Number(tierOverride);
  const targets = resolveTargets({ scope, workspaceDir, homeDir });
  const sourceRulePath = join(kitRoot, 'policy', 'rules', RULE_FILENAME);
  const ruleContent = readFileSync(sourceRulePath, 'utf8');
  // Zero-Tax Short Mode (v2.0): only install always_on rule for Tier 0 legacy fallback
  const installRule = tier <= 0;

  let existingHooks = {};
  let hadExistingHooks = existsSync(targets.hooksPath);
  if (hadExistingHooks) {
    existingHooks = JSON.parse(readFileSync(targets.hooksPath, 'utf8').replace(/^\uFEFF/, ''));
  }

  const hooksEntry = buildHooksEntry(tier, kitRoot);
  const mergedHooks = structuredClone(existingHooks);
  if (hooksEntry) {
    mergedHooks[HOOK_KEY] = hooksEntry;
  } else {
    delete mergedHooks[HOOK_KEY];
  }

  const backupPath = hadExistingHooks && hooksEntry
    ? `${targets.hooksPath}.pre-compact-kit.${Date.now()}.bak`
    : null;

  const manifest = {
    schemaVersion: 2,
    kitVersion: '2.0.0',
    installedAt: new Date().toISOString(),
    scope,
    tier,
    kitRoot: kitRoot.replace(/\\/g, '/'),
    hooksKey: HOOK_KEY,
    hooksPath: targets.hooksPath,
    rulePath: installRule ? targets.rulePath : null,
    hooksBackupPath: backupPath,
    hadExistingHooks,
    detectedSurfaces: Object.fromEntries(
      detection.surfaces.map((s) => [s.surface, { installed: s.installed, version: s.version, tier: s.capability.tier }])
    ),
  };

  if (!dryRun) {
    if (installRule) {
      writeUtf8NoBom(targets.rulePath, ruleContent);
    } else if (existsSync(targets.rulePath)) {
      unlinkSync(targets.rulePath);
    }
    if (hooksEntry) {
      if (backupPath) {
        mkdirSync(dirname(backupPath), { recursive: true });
        copyFileSync(targets.hooksPath, backupPath);
      }
      writeUtf8NoBom(targets.hooksPath, `${JSON.stringify(mergedHooks, null, 2)}\n`);
    }
    writeUtf8NoBom(targets.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return { dryRun, tier, targets, manifest, hooksEntry };
}

export function rollbackKit({ scope = 'workspace', workspaceDir = process.cwd(), homeDir = homedir() }) {
  const targets = resolveTargets({ scope, workspaceDir, homeDir });
  if (!existsSync(targets.manifestPath)) {
    return { ok: false, reason: `No manifest found at ${targets.manifestPath}` };
  }
  const manifest = JSON.parse(readFileSync(targets.manifestPath, 'utf8'));
  const actions = [];

  if (manifest.hooksBackupPath && existsSync(manifest.hooksBackupPath)) {
    copyFileSync(manifest.hooksBackupPath, targets.hooksPath);
    actions.push(`Restored hooks.json from ${manifest.hooksBackupPath}`);
  } else if (!manifest.hadExistingHooks && existsSync(targets.hooksPath)) {
    unlinkSync(targets.hooksPath);
    actions.push(`Removed created hooks.json at ${targets.hooksPath}`);
  } else if (existsSync(targets.hooksPath)) {
    const current = JSON.parse(readFileSync(targets.hooksPath, 'utf8').replace(/^\uFEFF/, ''));
    delete current[HOOK_KEY];
    writeUtf8NoBom(targets.hooksPath, `${JSON.stringify(current, null, 2)}\n`);
    actions.push(`Removed "${HOOK_KEY}" key from ${targets.hooksPath}`);
  }

  if (existsSync(targets.rulePath)) {
    unlinkSync(targets.rulePath);
    actions.push(`Removed rule ${targets.rulePath}`);
  }
  unlinkSync(targets.manifestPath);
  actions.push(`Removed manifest ${targets.manifestPath}`);

  return { ok: true, actions };
}

export function uninstallKit({ scope = 'workspace', workspaceDir = process.cwd(), homeDir = homedir() }) {
  const targets = resolveTargets({ scope, workspaceDir, homeDir });
  const actions = [];

  if (existsSync(targets.hooksPath)) {
    const current = JSON.parse(readFileSync(targets.hooksPath, 'utf8').replace(/^\uFEFF/, ''));
    if (Object.prototype.hasOwnProperty.call(current, HOOK_KEY)) {
      delete current[HOOK_KEY];
      writeUtf8NoBom(targets.hooksPath, `${JSON.stringify(current, null, 2)}\n`);
      actions.push(`Removed "${HOOK_KEY}" key from ${targets.hooksPath} (preserved other hooks)`);
    }
  }
  if (existsSync(targets.rulePath)) {
    unlinkSync(targets.rulePath);
    actions.push(`Removed ${targets.rulePath}`);
  }
  if (existsSync(targets.manifestPath)) {
    unlinkSync(targets.manifestPath);
    actions.push(`Removed ${targets.manifestPath}`);
  }
  return { ok: true, actions };
}

export function runDoctor({ scope = 'workspace', workspaceDir = process.cwd(), homeDir = homedir(), skipRegistry = false, kitRoot = KIT_ROOT }) {
  const targets = resolveTargets({ scope, workspaceDir, homeDir });
  const checks = [];
  const detection = detectAllSurfaces({ homeDir, skipRegistry });

  // 1. Check manifest & version drift
  let manifest = null;
  if (existsSync(targets.manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(targets.manifestPath, 'utf8'));
      checks.push({ name: 'manifest', ok: true, detail: `Installed tier=${manifest.tier} (${manifest.installedAt})` });
      const drifted = [];
      for (const s of detection.surfaces) {
        const prev = manifest.detectedSurfaces?.[s.surface]?.version || null;
        if (s.installed && prev && s.version && prev !== s.version) {
          drifted.push(`${s.surface}: ${prev} -> ${s.version}`);
        }
      }
      checks.push({
        name: 'version-drift',
        ok: drifted.length === 0,
        detail: drifted.length === 0 ? 'No surface version drift detected' : `Drift detected: ${drifted.join(', ')} (re-verify contract)`,
      });
    } catch (err) {
      checks.push({ name: 'manifest', ok: false, detail: `Invalid JSON: ${err.message}` });
    }
  } else {
    checks.push({ name: 'manifest', ok: false, detail: `Not installed at ${targets.manifestPath}` });
  }

  // 2. Check UTF-8 no-BOM & valid JSON on hooks.json and rule
  if (existsSync(targets.rulePath)) {
    const bom = hasUtf8Bom(targets.rulePath);
    const txt = readFileSync(targets.rulePath, 'utf8');
    const validTrigger = /^---\r?\n[\s\S]*?trigger:\s*always_on[\s\S]*?\r?\n---/.test(txt);
    checks.push({ name: 'rule-file', ok: !bom && validTrigger, detail: bom ? 'UTF-8 BOM detected (breaks older Windows App)' : (validTrigger ? 'OK (UTF-8 no-BOM, valid trigger)' : 'Invalid YAML frontmatter') });
  }

  if (existsSync(targets.hooksPath)) {
    const bom = hasUtf8Bom(targets.hooksPath);
    try {
      const parsed = JSON.parse(readFileSync(targets.hooksPath, 'utf8'));
      const hasKey = Boolean(parsed[HOOK_KEY]);
      checks.push({ name: 'hooks-json', ok: !bom && hasKey, detail: bom ? 'UTF-8 BOM detected' : (hasKey ? `Valid JSON, "${HOOK_KEY}" registered` : `Missing "${HOOK_KEY}" key`) });
    } catch (err) {
      checks.push({ name: 'hooks-json', ok: false, detail: `Invalid JSON: ${err.message}` });
    }
  }

  // 3. Live 0-token smoke test against core/hook-entry.mjs
  const entryScript = join(kitRoot, 'core', 'hook-entry.mjs');
  for (const evt of ['PreToolUse', 'PostToolUse', 'PreInvocation', 'Stop']) {
    try {
      const sample = JSON.stringify({
        hookEventName: evt,
        conversationId: 'doctor-smoke-check',
        cwd: workspaceDir,
        initialNumSteps: 1,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        continuationActive: false,
      });
      const t0 = Date.now();
      const out = execFileSync(process.execPath, [entryScript, evt], {
        input: sample,
        encoding: 'utf8',
        timeout: 4000,
      }).trim();
      const parsed = JSON.parse(out);
      const ms = Date.now() - t0;
      const valid = typeof parsed === 'object' && parsed !== null;
      checks.push({ name: `smoke:${evt}`, ok: valid && ms < 2000, detail: `OK in ${ms}ms -> ${out}` });
    } catch (err) {
      checks.push({ name: `smoke:${evt}`, ok: false, detail: err.message });
    }
  }

  return { ok: checks.every((c) => c.ok), checks, detection };
}

async function cliMain() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'detect';
  const homeDir = typeof args['home-override'] === 'string' ? args['home-override'] : homedir();
  const skipRegistry = Boolean(args['home-override']);
  const scope = args.scope === 'global' ? 'global' : 'workspace';
  const workspaceDir = typeof args.workspace === 'string' ? args.workspace : process.cwd();

  if (cmd === 'detect') {
    const report = detectAllSurfaces({ homeDir, skipRegistry });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Antigravity Surface Detection (${report.platform}, recommended Tier ${report.recommendedTier}):`);
      for (const s of report.surfaces) {
        console.log(`- [${s.installed ? 'INSTALLED' : 'absent'}] ${s.label}: version=${s.version || 'n/a'} | ${s.capability.tierLabel}`);
      }
    }
    return;
  }

  if (cmd === 'check-updates') {
    const detection = detectAllSurfaces({ homeDir, skipRegistry });
    const cachePath = join(KIT_ROOT, 'cache', 'releases-cache.json');
    const feed = await fetchOfficialReleases({ cachePath, offline: Boolean(args.offline) });
    const summary = detection.surfaces.map((s) => {
      const latestVer = feed.data?.latest?.[s.surface]?.version || null;
      const updateAvailable = Boolean(s.installed && s.version && latestVer && compareSemver(latestVer, s.version) > 0);
      return {
        surface: s.surface,
        installed: s.installed,
        currentVersion: s.version,
        latestVersion: latestVer,
        updateAvailable,
        tier: s.capability.tier,
      };
    });
    const out = { feedSource: feed.source, feedError: feed.error, surfaces: summary };
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`Antigravity Release Check (source: ${feed.source}${feed.error ? `, note: ${feed.error}` : ''}):`);
      for (const row of summary) {
        const status = !row.installed ? 'not installed' : (row.updateAvailable ? `UPDATE AVAILABLE (${row.currentVersion} -> ${row.latestVersion})` : `up to date (${row.currentVersion || 'n/a'})`);
        console.log(`- ${row.surface.padEnd(7)} | Tier ${row.tier} | ${status}`);
      }
    }
    return;
  }

  if (cmd === 'install') {
    const res = installKit({
      scope,
      workspaceDir,
      homeDir,
      tierOverride: args.tier !== undefined ? String(args.tier) : 'auto',
      dryRun: Boolean(args['dry-run']),
      skipRegistry,
    });
    console.log(JSON.stringify({ dryRun: res.dryRun, tier: res.tier, targets: res.targets }, null, 2));
    return;
  }

  if (cmd === 'doctor') {
    const res = runDoctor({ scope, workspaceDir, homeDir, skipRegistry });
    for (const c of res.checks) {
      console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === 'rollback') {
    const res = rollbackKit({ scope, workspaceDir, homeDir });
    console.log(JSON.stringify(res, null, 2));
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === 'uninstall') {
    const res = uninstallKit({ scope, workspaceDir, homeDir });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exitCode = 1;
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  cliMain().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
