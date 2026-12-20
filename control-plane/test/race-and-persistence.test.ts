import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { loadOrCreatePersistentKeyring, resolvePersistentPaths } from '../src/persistence.js';
import { DualCustodySagaEngine } from '../src/saga-engine.js';
import { IsolatedTargetCluster } from '../src/targets.js';

describe('Concurrency Race Safety & Crash-Recovery Persistence', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reloads persisted JSONL audit ledger with Ed25519 verification and fails closed if tampered on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frostlock-persist-'));
    tempDirs.push(dir);
    const paths = resolvePersistentPaths(dir);

    const keyring1 = loadOrCreatePersistentKeyring(dir);
    const ledger1 = new ImmutableAuditLedger(keyring1, paths.ledgerPath);
    ledger1.append({ eventType: 'FREEZE_ENGAGED', actor: 'system', summary: 'Freeze active' });
    ledger1.append({ eventType: 'CEDAR_DECISION', actor: 'alice', serviceId: 'promo-engine', summary: 'Denied deploy' });

    // Simulate process restart loading the same keypair + JSONL ledger
    const keyring2 = loadOrCreatePersistentKeyring(dir);
    assert.equal(keyring2.keyId, keyring1.keyId);
    const ledger2 = new ImmutableAuditLedger(keyring2, paths.ledgerPath);
    assert.equal(ledger2.list().length, 2);
    assert.equal(ledger2.verify().valid, true);

    // Append another event post-restart and verify unbroken chain
    ledger2.append({ eventType: 'LEASE_MINTED', actor: 'alice', serviceId: 'promo-engine', summary: 'Minted after restart' });
    assert.equal(ledger2.list().length, 3);
    assert.equal(ledger2.verify().valid, true);

    // Tamper 1 byte on disk and verify restart FAILS CLOSED
    const diskContent = fs.readFileSync(paths.ledgerPath, 'utf8');
    fs.writeFileSync(paths.ledgerPath, diskContent.replace('Denied deploy', 'Allowd deploy'), 'utf8');
    assert.throws(() => new ImmutableAuditLedger(keyring2, paths.ledgerPath), /FAIL-CLOSED/);
  });

  it('handles 20 concurrent proxy requests racing against exact TTL expiry with zero post-expiry leaks', async () => {
    const keyring = createKeyring('race-test');
    const cedar = new FrostlockCedarEngine();
    const ledger = new ImmutableAuditLedger(keyring);
    const actors = createInitialActors();
    const services = createInitialServices();
    const freezeWindow = createInitialFreezeWindow();

    const targets = new IsolatedTargetCluster();
    await targets.start(services);
    const proxy = new EphemeralBreakGlassProxy({ keyring, targets, ledger });
    await proxy.start(0);

    try {
      const saga = new DualCustodySagaEngine({ keyring, cedar, ledger, proxy });
      const started = saga.requestLease(
        {
          incidentId: 'INC-RACE',
          requesterId: 'alice',
          targetServiceId: 'promo-engine',
          action: 'ShedTraffic',
          ttlSeconds: 2,
          dryRunVerified: true,
          justification: 'Concurrency race verification',
        },
        actors,
        services,
        freezeWindow,
      );
      const phrase = buildTier1ConsentPhrase('promo-engine', 'ShedTraffic', 'INC-RACE');

      // Concurrent duplicate witness submissions must only mint ONE lease
      const [w1, w2] = await Promise.all([
        Promise.resolve(saga.submitWitness({ executionId: started.execution.executionId, witnessId: 'devon', consentPhrase: phrase }, actors, services, freezeWindow)),
        Promise.resolve(saga.submitWitness({ executionId: started.execution.executionId, witnessId: 'priya', consentPhrase: phrase }, actors, services, freezeWindow)),
      ]);
      const mintedLeases = [w1.lease, w2.lease].filter(Boolean);
      assert.equal(mintedLeases.length, 1, 'Expected exactly one minted lease under concurrent witness race');
      const lease = mintedLeases[0]!;

      // Fire 20 requests staggered across T+0ms .. T+2400ms (crossing the 2000ms expiry boundary)
      const results = await Promise.all(
        Array.from({ length: 20 }, async (_, idx) => {
          await new Promise((r) => setTimeout(r, idx * 125));
          const sentAt = Date.now();
          try {
            const resp = await fetch(`${proxy.getBaseUrl()}/proxy/promo-engine/diag`, {
              headers: { 'x-frostlock-lease': lease.token.tokenString },
            });
            return { sentAt, status: resp.status };
          } catch {
            // Connection reset mid-flight by exact-ms severance is valid fail-closed behavior
            return { sentAt, status: 499 };
          }
        }),
      );

      // Every request sent clearly after expiresAtMs (+60ms safety window) MUST NOT receive 200
      for (const r of results) {
        if (r.sentAt > lease.expiresAtMs + 60) {
          assert.notEqual(r.status, 200, `Post-expiry leak detected at +${r.sentAt - lease.expiresAtMs}ms!`);
        }
      }
      assert.equal(lease.status, 'EXPIRED');
      assert.equal(ledger.verify().valid, true);
    } finally {
      await proxy.stop();
      await targets.stop();
    }
  });
});
