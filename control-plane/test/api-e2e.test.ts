import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTier1ConsentPhrase } from '../src/domain.js';
import { startFrostlockServer, type FrostlockRuntime } from '../src/server.js';

describe('FROSTLOCK Control Plane E2E (Cedar + Python Twin + Saga + Proxy + Replay Diff)', () => {
  let rt: FrostlockRuntime | null = null;

  afterEach(async () => {
    await rt?.stop();
    rt = null;
  });

  it('runs the full holiday incident lifecycle end-to-end', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0 });

    // 1. Health & validated Cedar schema
    const health = await fetch(`${rt.baseUrl}/api/health`).then((r) => r.json()) as {
      ok: boolean;
      cedarValidated: boolean;
      mode: string;
    };
    assert.equal(health.ok, true);
    assert.equal(health.cedarValidated, true);
    assert.equal(health.mode, 'LOCAL_SIM');

    // 2. Python Strands twin investigation
    const inv = await fetch(`${rt.baseUrl}/api/graph/investigate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serviceId: 'promo-engine' }),
    }).then((r) => r.json()) as {
      runtime: string;
      canMutateInfrastructure: boolean;
      recommendedProposal: { action: string; serviceId: string };
    };
    assert.equal(inv.runtime, 'python-strands-cli');
    assert.equal(inv.canMutateInfrastructure, false);
    assert.equal(inv.recommendedProposal.action, 'ShedTraffic');
    assert.equal(inv.recommendedProposal.serviceId, 'promo-engine');

    // 3. Adversarial Cedar check via API
    const deny = await fetch(`${rt.baseUrl}/api/cedar/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        principal: 'Frostlock::Agent::"strands-sre-01"',
        action: 'Frostlock::Action::"DeployRelease"',
        resource: 'Frostlock::Service::"checkout-ledger"',
        context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
      }),
    }).then((r) => r.json()) as { decision: string };
    assert.equal(deny.decision, 'DENY');

    // 4. Tier 1 break-glass request -> witness -> execute ShedTraffic -> revoke -> Replay Diff
    const reqRes = await fetch(`${rt.baseUrl}/api/leases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        incidentId: 'INC-2026-1224',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        ttlSeconds: 30,
        dryRunVerified: true,
        justification: 'Relieve shared cart-redis contention',
      }),
    }).then((r) => r.json()) as { execution: { executionId: string; status: string } };
    assert.equal(reqRes.execution.status, 'WAITING_FOR_WITNESS');

    const witRes = await fetch(`${rt.baseUrl}/api/saga/${reqRes.execution.executionId}/witness`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        witnessId: 'devon',
        consentPhrase: buildTier1ConsentPhrase('promo-engine', 'ShedTraffic', 'INC-2026-1224'),
      }),
    }).then((r) => r.json()) as { lease: { leaseId: string } };
    assert.ok(witRes.lease?.leaseId);

    const execRes = await fetch(`${rt.baseUrl}/api/leases/${witRes.lease.leaseId}/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'POST', path: '/action/ShedTraffic' }),
    }).then((r) => r.json()) as { ok: boolean; status: number };
    assert.equal(execRes.ok, true);
    assert.equal(execRes.status, 200);

    await fetch(`${rt.baseUrl}/api/leases/${witRes.lease.leaseId}/revoke`, { method: 'POST' });

    const replay = await fetch(`${rt.baseUrl}/api/replay-diff/maya`).then((r) => r.json()) as {
      dndMaintained: boolean;
      approvedExceptionsCount: number;
      ledgerIntegrity: { valid: boolean };
    };
    assert.equal(replay.dndMaintained, true);
    assert.equal(replay.approvedExceptionsCount, 1);
    assert.equal(replay.ledgerIntegrity.valid, true);

    // 5. Tamper check breaks clone but leaves live chain intact
    const tamper = await fetch(`${rt.baseUrl}/api/ledger/tamper-check`, { method: 'POST' }).then((r) => r.json()) as {
      originalValid: boolean;
      tamperedResult: { valid: boolean };
    };
    assert.equal(tamper.originalValid, true);
    assert.equal(tamper.tamperedResult.valid, false);
  });
});
