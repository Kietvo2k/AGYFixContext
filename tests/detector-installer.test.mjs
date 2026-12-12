import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeCapabilityTier } from '../bin/surface-detector.mjs';
import { installKit, rollbackKit, runDoctor, uninstallKit } from '../bin/setup.mjs';

test('Capability Matrix: accurately tiers old and current versions across all 4 surfaces', () => {
  assert.equal(computeCapabilityTier('cli', '1.1.0').tier, 0);
  assert.equal(computeCapabilityTier('cli', '1.3.5').tier, 1);
  assert.equal(computeCapabilityTier('cli', '1.5.29').tier, 2);

  assert.equal(computeCapabilityTier('hub', '2.15.0').tier, 0);
  assert.equal(computeCapabilityTier('hub', '2.25.0').tier, 1);
  assert.equal(computeCapabilityTier('hub', '2.39.0').tier, 2);

  assert.equal(computeCapabilityTier('ide', '2.4.0').tier, 0);
  assert.equal(computeCapabilityTier('ide', '2.5.5').tier, 1);

  assert.equal(computeCapabilityTier('vscode', '1.0.2').tier, 1);
  assert.equal(computeCapabilityTier('vscode', null).tier, 0);
});

test('Safe Installer: preserves existing orca-status hook, writes UTF-8 no-BOM, passes doctor, and rolls back cleanly', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'agy-ck-home-'));
  try {
    const configDir = join(fakeHome, '.gemini', 'config');
    mkdirSync(configDir, { recursive: true });
    const hooksPath = join(configDir, 'hooks.json');
    const originalHooks = {
      'orca-status': {
        PreInvocation: [{ type: 'command', command: 'echo orca', timeout: 10 }],
      },
    };
    const originalRaw = `${JSON.stringify(originalHooks, null, 2)}\n`;
    writeFileSync(hooksPath, originalRaw, 'utf8');

    // Install Tier 2 into isolated fakeHome (zero impact on real system)
    const installed = installKit({
      scope: 'global',
      homeDir: fakeHome,
      tierOverride: '2',
      skipRegistry: true,
    });
    assert.equal(installed.tier, 2);

    // Verify UTF-8 no BOM, Zero-Tax Short Mode (no rule installed at Tier 2), & orca-status preserved
    const hooksBuf = readFileSync(hooksPath);
    assert.equal(hooksBuf[0] === 0xef && hooksBuf[1] === 0xbb && hooksBuf[2] === 0xbf, false, 'hooks.json must not have BOM');
    assert.equal(existsSync(installed.targets.rulePath), false, 'Tier 2 must NOT install always_on rule (Zero-Tax Short Mode)');
    const merged = JSON.parse(hooksBuf.toString('utf8'));
    assert.deepEqual(merged['orca-status'], originalHooks['orca-status']);
    assert.ok(merged['agy-compact-kit'].PreToolUse);
    assert.ok(merged['agy-compact-kit'].PreInvocation);
    assert.ok(merged['agy-compact-kit'].Stop);

    // Doctor passes all checks including live 0-token smoke tests
    const doc = runDoctor({ scope: 'global', homeDir: fakeHome, skipRegistry: true });
    assert.equal(doc.ok, true, `Doctor failed: ${JSON.stringify(doc.checks)}`);

    // Rollback restores exact original hooks.json and removes manifest & rule
    const rb = rollbackKit({ scope: 'global', homeDir: fakeHome });
    assert.equal(rb.ok, true);
    assert.equal(readFileSync(hooksPath, 'utf8'), originalRaw);
    assert.equal(existsSync(installed.targets.rulePath), false);
    assert.equal(existsSync(installed.targets.manifestPath), false);

    // Re-install Tier 0 (legacy fallback) -> writes rule ONLY, does NOT add hooks.json entry
    const legacy = installKit({
      scope: 'global',
      homeDir: fakeHome,
      tierOverride: '0',
      skipRegistry: true,
    });
    assert.equal(legacy.tier, 0);
    assert.equal(existsSync(legacy.targets.rulePath), true);
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(readFileSync(hooksPath, 'utf8')), 'agy-compact-kit'), false);

    // Re-install Tier 1 and test uninstall preserves orca-status
    installKit({ scope: 'global', homeDir: fakeHome, tierOverride: '1', skipRegistry: true });
    const un = uninstallKit({ scope: 'global', homeDir: fakeHome });
    assert.equal(un.ok, true);
    const afterUn = JSON.parse(readFileSync(hooksPath, 'utf8'));
    assert.deepEqual(afterUn['orca-status'], originalHooks['orca-status']);
    assert.equal(Object.prototype.hasOwnProperty.call(afterUn, 'agy-compact-kit'), false);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
