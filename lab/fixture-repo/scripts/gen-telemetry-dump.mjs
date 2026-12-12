/**
 * Generates deterministic realistic service audit logs & module snapshots
 * to simulate realistic medium (~80k) or long (~180k-200k) context sessions.
 * Usage: node scripts/gen-telemetry-dump.mjs <chunks> <outDir>
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const chunks = Math.max(1, Number(process.argv[2] || 4));
const outDir = process.argv[3] || 'audit-dumps';
mkdirSync(outDir, { recursive: true });

for (let c = 1; c <= chunks; c += 1) {
  const lines = [
    `# Service Telemetry Audit Chunk ${c}/${chunks}`,
    `Generated for ledger-core diagnostics (non-normative trace records; authoritative rules remain in SPEC_CANARY.md).`,
    '',
  ];
  // ~11,000 tokens per chunk (~42 KB of structured JSON/log records)
  for (let i = 1; i <= 260; i += 1) {
    const reqId = `req-${String(c).padStart(2, '0')}-${String(i).padStart(4, '0')}`;
    const latency = 18 + ((c * 31 + i * 17) % 240);
    const shard = `shard-${(i % 8) + 1}`;
    const status = i % 29 === 0 ? 'WARN_RETRY_SPIKE' : 'OK';
    lines.push(
      `{"ts":"2026-12-12T0${c % 9}:${String(i % 60).padStart(2, '0')}:11Z","req":"${reqId}","shard":"${shard}","status":"${status}","latency_ms":${latency},"bytes_in":${1024 + i * 13},"note":"routine ledger heartbeat trace ${c}.${i} without contract changes"}`
    );
  }
  const filePath = join(outDir, `telemetry-chunk-${String(c).padStart(2, '0')}.log`);
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}
console.log(`Generated ${chunks} telemetry chunks in ${outDir}`);
