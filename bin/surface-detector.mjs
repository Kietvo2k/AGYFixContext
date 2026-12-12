/**
 * @fileoverview Multi-surface detector (CLI, App 2.0 Hub, Standalone IDE, VS Code Extension),
 * version capability matrix, and official public releases.json update checker.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const RELEASES_FEED_URL = 'https://antigravity.google/api/releases.json';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function parseSemver(raw) {
  const m = String(raw || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Computes supported capability tier (0 = Legacy Rules-Only, 1 = Core Hooks, 2 = Full Guarded Mode)
 * for a given Antigravity surface and installed version.
 *
 * @param {'cli'|'hub'|'ide'|'vscode'} surface
 * @param {string|null} version
 */
export function computeCapabilityTier(surface, version) {
  const base = {
    tier: 0,
    tierLabel: 'Tier 0 (Legacy / Rules-Only)',
    supportsHooks: false,
    supportsCoreHooks: false,
    supportsStopGate: false,
    supportsReadBudgetGuard: false,
    supportsSlashCompact: false,
    supportsAutoCompactOverride: false,
    notes: [],
  };

  if (!version || !parseSemver(version)) {
    base.notes.push('Version unknown — defaulting safely to Tier 0 (Rules-Only).');
    return base;
  }

  if (surface === 'cli') {
    if (compareSemver(version, '1.5.15') >= 0) {
      return {
        tier: 2,
        tierLabel: 'Tier 2 (Full Guarded Mode)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: true,
        supportsReadBudgetGuard: true,
        supportsSlashCompact: true,
        supportsAutoCompactOverride: true,
        notes: ['Full hooks, /compact, Stop gate, and AGY_CLI_AUTO_COMPACT_OVERRIDE supported.'],
      };
    }
    if (compareSemver(version, '1.2.15') >= 0) {
      return {
        tier: 1,
        tierLabel: 'Tier 1 (Core Stable Hooks)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: false,
        supportsReadBudgetGuard: false,
        supportsSlashCompact: true,
        supportsAutoCompactOverride: false,
        notes: ['Older CLI (<1.5.15): Stop gate & auto-compact override disabled for safety.'],
      };
    }
    base.notes.push('Legacy CLI (<1.2.15): hooks/compact immature; using Rules-Only fallback.');
    return base;
  }

  if (surface === 'hub') {
    if (compareSemver(version, '2.35.0') >= 0) {
      return {
        tier: 2,
        tierLabel: 'Tier 2 (Full Guarded Mode)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: true,
        supportsReadBudgetGuard: true,
        supportsSlashCompact: true,
        supportsAutoCompactOverride: false,
        notes: ['Antigravity 2.0 App >= 2.35: full hooks + /compact supported (no env compact override).'],
      };
    }
    if (compareSemver(version, '2.21.0') >= 0) {
      return {
        tier: 1,
        tierLabel: 'Tier 1 (Core Stable Hooks)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: false,
        supportsReadBudgetGuard: false,
        supportsSlashCompact: true,
        supportsAutoCompactOverride: false,
        notes: ['Antigravity App 2.21–2.34: Core hooks enabled; Stop gate gated off for older hook ordering.'],
      };
    }
    base.notes.push('Legacy Antigravity App (<2.21.0): using Rules-Only fallback.');
    return base;
  }

  if (surface === 'ide') {
    if (compareSemver(version, '2.5.0') >= 0) {
      return {
        tier: 1,
        tierLabel: 'Tier 1 (Core Stable Hooks)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: false,
        supportsReadBudgetGuard: false,
        supportsSlashCompact: false,
        supportsAutoCompactOverride: false,
        notes: ['Standalone Antigravity IDE: Core hooks supported; /compact is CLI/App-only.'],
      };
    }
    base.notes.push('Legacy Antigravity IDE (<2.5.0): using Rules-Only fallback.');
    return base;
  }

  if (surface === 'vscode') {
    if (compareSemver(version, '1.0.0') >= 0) {
      return {
        tier: 1,
        tierLabel: 'Tier 1 (Core Stable Hooks)',
        supportsHooks: true,
        supportsCoreHooks: true,
        supportsStopGate: false,
        supportsReadBudgetGuard: false,
        supportsSlashCompact: false,
        supportsAutoCompactOverride: false,
        notes: ['Official VS Code extension (Google.google-antigravity): shares ~/.gemini/config/hooks.json via local agy backend.'],
      };
    }
    base.notes.push('Older VS Code extension: using Rules-Only fallback.');
    return base;
  }

  return base;
}

function queryWindowsUninstallApps() {
  if (process.platform !== 'win32') return [];
  try {
    const ps = `Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*, HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Antigravity' } | Select-Object DisplayName, DisplayVersion, InstallLocation | ConvertTo-Json -Compress`;
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function detectCli(homeDir, env) {
  const appDataDir = join(homeDir, '.gemini', 'antigravity-cli');
  const defaultWinBin = join(env.LOCALAPPDATA || join(homeDir, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe');
  let version = null;
  let binaryPath = existsSync(defaultWinBin) ? defaultWinBin : '';

  try {
    const out = execFileSync(binaryPath || 'agy', ['--version'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const sem = parseSemver(out);
    if (sem) version = sem.join('.');
  } catch {
    // CLI not on PATH or not installed
  }

  const installed = Boolean(version || binaryPath || existsSync(appDataDir));
  return {
    surface: 'cli',
    label: 'Antigravity CLI (agy)',
    installed,
    version,
    binaryPath: binaryPath || null,
    appDataDir,
    capability: computeCapabilityTier('cli', version),
  };
}

function detectHub(homeDir, env, regApps) {
  const appDataDir = join(homeDir, '.gemini', 'antigravity');
  const exePath = join(env.LOCALAPPDATA || join(homeDir, 'AppData', 'Local'), 'Programs', 'Antigravity', 'Antigravity.exe');
  const regEntry = regApps.find(
    (a) => /^Antigravity\b/i.test(String(a.DisplayName || '')) && !/IDE/i.test(String(a.DisplayName || ''))
  );
  let version = regEntry?.DisplayVersion ? (parseSemver(regEntry.DisplayVersion)?.join('.') || null) : null;

  if (!version) {
    const pkgPath = join(dirname(exePath), 'resources', 'app', 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        version = parseSemver(pkg.version)?.join('.') || null;
      } catch {
        // ignore
      }
    }
  }

  const installed = Boolean(version || existsSync(exePath) || existsSync(appDataDir));
  return {
    surface: 'hub',
    label: 'Antigravity 2.0 App (Chat/Hub)',
    installed,
    version,
    binaryPath: existsSync(exePath) ? exePath : null,
    appDataDir,
    capability: computeCapabilityTier('hub', version),
  };
}

function detectIde(homeDir, regApps) {
  const appDataDir = join(homeDir, '.gemini', 'antigravity-ide');
  const regEntry = regApps.find((a) => /Antigravity\s+IDE/i.test(String(a.DisplayName || '')));
  let version = regEntry?.DisplayVersion ? (parseSemver(regEntry.DisplayVersion)?.join('.') || null) : null;
  const installLocation = regEntry?.InstallLocation || null;

  const installed = Boolean(version || installLocation || existsSync(appDataDir));
  return {
    surface: 'ide',
    label: 'Antigravity IDE (Standalone)',
    installed,
    version,
    binaryPath: installLocation,
    appDataDir,
    capability: computeCapabilityTier('ide', version),
  };
}

function detectVscodeExtension(homeDir) {
  const extRoot = join(homeDir, '.vscode', 'extensions');
  let version = null;
  let extDir = null;
  const thirdParty = [];

  if (existsSync(extRoot)) {
    try {
      for (const name of readdirSync(extRoot)) {
        if (/^google\.google-antigravity-/i.test(name)) {
          extDir = join(extRoot, name);
          const pkgPath = join(extDir, 'package.json');
          if (existsSync(pkgPath)) {
            try {
              const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
              version = parseSemver(pkg.version)?.join('.') || parseSemver(name)?.join('.') || null;
            } catch {
              version = parseSemver(name)?.join('.') || null;
            }
          } else {
            version = parseSemver(name)?.join('.') || null;
          }
        } else if (/antigravity/i.test(name)) {
          thirdParty.push(name);
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    surface: 'vscode',
    label: 'Antigravity for VS Code (Google.google-antigravity)',
    installed: Boolean(extDir),
    version,
    binaryPath: extDir,
    appDataDir: join(homeDir, '.gemini', 'config'),
    thirdPartyExtensions: thirdParty,
    capability: computeCapabilityTier('vscode', version),
  };
}

/**
 * Scans all 4 Antigravity surfaces on the machine (strictly read-only).
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv, skipRegistry?: boolean }} [opts]
 */
export function detectAllSurfaces({ homeDir = homedir(), env = process.env, skipRegistry = false } = {}) {
  const regApps = skipRegistry ? [] : queryWindowsUninstallApps();
  const surfaces = [
    detectCli(homeDir, env),
    detectHub(homeDir, env, regApps),
    detectIde(homeDir, regApps),
    detectVscodeExtension(homeDir),
  ];

  const installedTiers = surfaces.filter((s) => s.installed).map((s) => s.capability.tier);
  const recommendedTier = installedTiers.length > 0 ? Math.max(...installedTiers) : 0;

  return {
    detectedAt: new Date().toISOString(),
    platform: process.platform,
    homeDir,
    sharedConfigDir: join(homeDir, '.gemini', 'config'),
    globalHooksPath: join(homeDir, '.gemini', 'config', 'hooks.json'),
    recommendedTier,
    surfaces,
  };
}

/**
 * Fetches official public releases.json with 24h local cache and graceful offline fallback.
 * @param {{ cachePath: string, offline?: boolean, ttlMs?: number }} opts
 */
export async function fetchOfficialReleases({ cachePath, offline = false, ttlMs = CACHE_TTL_MS }) {
  let cached = null;
  if (cachePath && existsSync(cachePath)) {
    try {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
      const ageMs = Date.now() - Number(raw.fetchedAtMs || 0);
      cached = raw.data || null;
      if (cached && (offline || ageMs < ttlMs)) {
        return { source: 'cache', data: cached, error: null };
      }
    } catch {
      // ignore stale/corrupt cache
    }
  }

  if (offline) {
    return { source: 'offline-none', data: cached, error: cached ? null : 'Offline mode and no cached releases.json' };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(RELEASES_FEED_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (cachePath) {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, `${JSON.stringify({ fetchedAtMs: Date.now(), data }, null, 2)}\n`, 'utf8');
    }
    return { source: 'live', data, error: null };
  } catch (err) {
    return {
      source: cached ? 'stale-cache' : 'error',
      data: cached,
      error: err?.message || String(err),
    };
  }
}
