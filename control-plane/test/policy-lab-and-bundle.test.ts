import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFrostlockServer, type FrostlockRuntime } from '../src/server.js';

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'cli', 'frostlock.mjs');

describe('Cedar What-If Policy Regression Lab, Live Roster Controls & Offline Compliance Bundle', () => {
  let rt: FrostlockRuntime | null = null;
  const tempFiles: string[] = [];

  afterEach(async () => {
    await rt?.stop();
    rt = null;
    for (const f of tempFiles.splice(0)) fs.rmSync(f, { force: true });
  });

  it('catches critical Cedar policy regressions in sandboxed What-If diff lab without mutating live policies', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0 });
    const policies = await fetch(`${rt.baseUrl}/api/cedar/policies`).then((r) => r.json()) as {
      files: Array<{ name: string; content: string }>;
    };
    const agentFile = policies.files.find((f) => f.name === 'agent-bounds.cedar')!;

    // 1. Unmodified candidate passes all 24 vectors
    const clean = await fetch(`${rt.baseUrl}/api/cedar/diff-lab`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'agent-bounds.cedar', candidateContent: agentFile.content }),
    }).then((r) => r.json()) as { safeToDeploy: boolean; criticalRegressions: number; totalVectors: number };
    assert.equal(clean.safeToDeploy, true);
    assert.equal(clean.criticalRegressions, 0);
    assert.equal(clean.totalVectors, 24);

    // 2. Weakening policy by permitting Agent ShedTraffic triggers CRITICAL_REGRESSION
    const weakened = `${agentFile.content.replace(/Frostlock::Action::"ShedTraffic",\r?\n/, '')}\n@id("unsafe-agent-shed")\npermit (principal is Frostlock::Agent, action == Frostlock::Action::"ShedTraffic", resource);`;
    const reg = await fetch(`${rt.baseUrl}/api/cedar/diff-lab`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'agent-bounds.cedar', candidateContent: weakened }),
    }).then((r) => r.json()) as { safeToDeploy: boolean; criticalRegressions: number; flips: Array<{ vectorId: string }> };
    assert.equal(reg.safeToDeploy, false);
    assert.ok(reg.criticalRegressions >= 1);
    assert.ok(reg.flips.some((f) => f.vectorId === 'deny-agent-shed-traffic'));
  });

  it('exports Ed25519-signed Compliance Audit Bundle verified offline by CLI and catches 1-byte tamper', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0 });

    // Generate live activity + live roster mutation + terminal command
    const leaseRes = await fetch(`${rt.baseUrl}/api/leases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        incidentId: 'INC-BUNDLE-1',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ReadDiagnostics',
        ttlSeconds: 20,
        justification: 'Bundle export test',
      }),
    }).then((r) => r.json()) as { lease: { leaseId: string } };

    const termDiag = await fetch(`${rt.baseUrl}/api/leases/${leaseRes.lease.leaseId}/terminal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'diag' }),
    }).then((r) => r.json()) as { ok: boolean; output: string };
    assert.equal(termDiag.ok, true);
    assert.ok(termDiag.output.includes('200 OK promo-engine'));

    // Export Compliance Bundle
    const bundle = await fetch(`${rt.baseUrl}/api/replay-diff/maya/bundle`).then((r) => r.json()) as Record<string, any>;
    assert.ok(bundle.bundleHash);
    assert.ok(bundle.bundleSignatureHex);
    assert.ok(bundle.markdownReport.includes('FROSTLOCK Post-Holiday Compliance Audit Report'));

    const bundlePath = path.join(os.tmpdir(), `frostlock-bundle-${Date.now()}.json`);
    tempFiles.push(bundlePath);
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), 'utf8');

    // Verify 100% offline via CLI
    const verifyOk = spawnSync(process.execPath, [CLI_PATH, 'verify-bundle', bundlePath], { encoding: 'utf8' });
    assert.equal(verifyOk.status, 0, `Offline CLI verify failed: ${verifyOk.stdout} ${verifyOk.stderr}`);
    const parsedOk = JSON.parse(verifyOk.stdout);
    assert.equal(parsedOk.valid, true);
    assert.equal(parsedOk.chainValid, true);

    // Mutate 1 byte in the exported bundle and confirm CLI rejects with exit code 2
    const tampered = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    tampered.ledgerEntries[0].summary = `${tampered.ledgerEntries[0].summary} [TAMPERED]`;
    const tamperedPath = path.join(os.tmpdir(), `frostlock-bundle-bad-${Date.now()}.json`);
    tempFiles.push(tamperedPath);
    fs.writeFileSync(tamperedPath, JSON.stringify(tampered, null, 2), 'utf8');

    const verifyBad = spawnSync(process.execPath, [CLI_PATH, 'verify-bundle', tamperedPath], { encoding: 'utf8' });
    assert.equal(verifyBad.status, 2);
    assert.equal(JSON.parse(verifyBad.stdout).valid, false);
  });

  it('switches architecture presets and toggles Holiday DND live (immediately flipping Cedar decisions)', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0 });

    const preset = await fetch(`${rt.baseUrl}/api/presets/fintech-settlement/activate`, { method: 'POST' }).then((r) => r.json()) as {
      ok: boolean;
      presetId: string;
    };
    assert.equal(preset.ok, true);
    assert.equal(preset.presetId, 'fintech-settlement');

    // Toggle alice onto holiday vacation -> witness approval must immediately flip from ALLOW to DENY!
    await fetch(`${rt.baseUrl}/api/controls/actor/alice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ onVacation: true, onDuty: false, dndActive: true }),
    });
    const denied = await fetch(`${rt.baseUrl}/api/cedar/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        principal: 'Frostlock::Human::"alice"',
        action: 'Frostlock::Action::"ApproveWitness"',
        resource: 'Frostlock::Service::"promo-engine"',
        context: { selfApproved: false, requesterId: 'devon', consentPhraseMatched: true },
      }),
    }).then((r) => r.json()) as { decision: string };
    assert.equal(denied.decision, 'DENY');
  });
});
