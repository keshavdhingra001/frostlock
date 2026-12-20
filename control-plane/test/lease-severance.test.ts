import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { FrostlockCedarEngine } from '../src/cedar-engine.js';
import { createKeyring } from '../src/crypto.js';
import {
  buildTier1ConsentPhrase,
  createInitialActors,
  createInitialFreezeWindow,
  createInitialServices,
} from '../src/domain.js';
import { ImmutableAuditLedger } from '../src/ledger.js';
import { EphemeralBreakGlassProxy } from '../src/local-proxy.js';
import { DualCustodySagaEngine } from '../src/saga-engine.js';
import { IsolatedTargetCluster } from '../src/targets.js';

describe('Ephemeral Break-Glass Proxy & Exact-ms Socket Severance', () => {
  let targets: IsolatedTargetCluster | null = null;
  let proxy: EphemeralBreakGlassProxy | null = null;

  afterEach(async () => {
    await proxy?.stop();
    await targets?.stop();
    proxy = null;
    targets = null;
  });

  it('physically severs an active streaming TCP socket when TTL expires and blocks post-expiry traffic', async () => {
    const keyring = createKeyring('proxy-test');
    const cedar = new FrostlockCedarEngine();
    const ledger = new ImmutableAuditLedger(keyring);
    const actors = createInitialActors();
    const services = createInitialServices();
    const freezeWindow = createInitialFreezeWindow();

    targets = new IsolatedTargetCluster();
    await targets.start(services);

    proxy = new EphemeralBreakGlassProxy({ keyring, targets, ledger });
    await proxy.start(0);

    const saga = new DualCustodySagaEngine({ keyring, cedar, ledger, proxy });
    const reqRes = saga.requestLease(
      {
        incidentId: 'INC-9001',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ReadDiagnostics',
        ttlSeconds: 2,
        justification: 'Live stream severance proof',
      },
      actors,
      services,
      freezeWindow,
    );
    assert.ok(reqRes.lease, 'Expected Tier 0 lease');
    const lease = reqRes.lease;

    // 1. No token -> 401 default-deny
    const unauthStatus = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/diag`).then((r) => r.status);
    assert.equal(unauthStatus, 401);

    // 2. Valid Tier 0 token can read /diag
    const diagRes = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/diag`, {
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(diagRes.status, 200);

    // 3. Tier 0 lease cannot escalate to ShedTraffic or FlushCache
    const escalateRes = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/action/ShedTraffic`, {
      method: 'POST',
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(escalateRes.status, 403);

    const flushRes = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/action/FlushCache`, {
      method: 'POST',
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(flushRes.status, 403);

    // 4. Open a real persistent streaming HTTP connection and hold it open until TTL hits 0
    let framesReceived = 0;
    const severEvent = await new Promise<{ closedAtMs: number; errored: boolean }>((resolve) => {
      const req = http.request(
        `${proxy!.getBaseUrl()}/proxy/promo-engine/stream`,
        { headers: { 'x-frostlock-lease': lease.token.tokenString } },
        (res) => {
          res.on('data', (chunk) => {
            if (chunk.toString('utf8').includes('telemetry-frame')) {
              framesReceived += 1;
            }
          });
          res.on('close', () => resolve({ closedAtMs: Date.now(), errored: false }));
          res.on('error', () => resolve({ closedAtMs: Date.now(), errored: true }));
        },
      );
      req.on('error', () => resolve({ closedAtMs: Date.now(), errored: true }));
      req.end();
    });

    assert.ok(framesReceived >= 1, `Expected streaming frames before TTL expiry, got ${framesReceived}`);
    assert.equal(lease.status, 'EXPIRED');
    assert.equal(lease.severReason, 'TTL_EXPIRED');
    assert.equal(lease.activeConnections, 0);
    assert.ok(severEvent.closedAtMs >= lease.expiresAtMs - 30, 'Socket closed prematurely');
    assert.ok(severEvent.closedAtMs - lease.expiresAtMs < 500, `Severance jitter too high: ${severEvent.closedAtMs - lease.expiresAtMs}ms`);

    // 5. Post-expiry request must be hard-rejected with 401
    const postExpiry = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/diag`, {
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(postExpiry.status, 401);
    assert.ok(lease.packetsRejectedPostExpiry >= 1);
    assert.equal(ledger.verify().valid, true);
  });

  it('enforces target scoping and manual kill-switch severance on Tier 1 leases', async () => {
    const keyring = createKeyring('proxy-tier1');
    const cedar = new FrostlockCedarEngine();
    const ledger = new ImmutableAuditLedger(keyring);
    const actors = createInitialActors();
    const services = createInitialServices();
    const freezeWindow = createInitialFreezeWindow();

    targets = new IsolatedTargetCluster();
    await targets.start(services);
    proxy = new EphemeralBreakGlassProxy({ keyring, targets, ledger });
    await proxy.start(0);

    const saga = new DualCustodySagaEngine({ keyring, cedar, ledger, proxy });
    const started = saga.requestLease(
      {
        incidentId: 'INC-2026',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        ttlSeconds: 30,
        dryRunVerified: true,
        justification: 'Relieve cart-redis pressure',
      },
      actors,
      services,
      freezeWindow,
    );
    const witnessed = saga.submitWitness(
      {
        executionId: started.execution.executionId,
        witnessId: 'devon',
        consentPhrase: buildTier1ConsentPhrase('promo-engine', 'ShedTraffic', 'INC-2026'),
      },
      actors,
      services,
      freezeWindow,
    );
    assert.ok(witnessed.lease);
    const lease = witnessed.lease;

    // Cross-target replay attempt must be blocked (403 LEASE_SCOPE_MISMATCH)
    const wrongTarget = await fetch(`${proxy.getBaseUrl()}/proxy/checkout-ledger/diag`, {
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(wrongTarget.status, 403);

    // Legitimate allowlisted action succeeds on bound target
    const shedOk = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/action/ShedTraffic`, {
      method: 'POST',
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(shedOk.status, 200);
    assert.equal(targets.getSnapshot('promo-engine')?.trafficShedPct, 80);
    assert.equal(targets.getSnapshot('checkout-ledger')?.latencyP99Ms, 74);

    // Kill switch revokes immediately
    proxy.severLease(lease.leaseId, 'MANUAL_KILL_SWITCH');
    assert.equal(lease.status, 'REVOKED');
    const postKill = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/diag`, {
      headers: { 'x-frostlock-lease': lease.token.tokenString },
    });
    assert.equal(postKill.status, 401);
  });
});
