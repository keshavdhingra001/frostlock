import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FrostlockCedarEngine } from '../src/cedar-engine.js';
import { createKeyring } from '../src/crypto.js';
import {
  buildTier1ConsentPhrase,
  buildTier2DndConsentPhrase,
  createInitialActors,
  createInitialFreezeWindow,
  createInitialServices,
} from '../src/domain.js';
import { ImmutableAuditLedger } from '../src/ledger.js';
import { EphemeralBreakGlassProxy } from '../src/local-proxy.js';
import { DualCustodySagaEngine } from '../src/saga-engine.js';
import { IsolatedTargetCluster } from '../src/targets.js';

function createHarness() {
  const keyring = createKeyring('saga-test');
  const cedar = new FrostlockCedarEngine();
  const ledger = new ImmutableAuditLedger(keyring);
  const targets = new IsolatedTargetCluster();
  const proxy = new EphemeralBreakGlassProxy({ keyring, targets, ledger });
  const saga = new DualCustodySagaEngine({ keyring, cedar, ledger, proxy });
  return {
    saga,
    ledger,
    proxy,
    actors: createInitialActors(),
    services: createInitialServices(),
    freezeWindow: createInitialFreezeWindow(),
  };
}

describe('Dual-Custody Step Functions Saga Semantics', () => {
  it('blocks unauthorized deploys, AI mutations, and cart-redis flush fail-closed', () => {
    const h = createHarness();
    const deploy = h.saga.requestLease(
      {
        incidentId: 'INC-1',
        requesterId: 'alice',
        targetServiceId: 'checkout-ledger',
        action: 'DeployRelease',
        justification: 'Sneak in hotfix',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(deploy.execution.status, 'DENIED');
    assert.equal(deploy.lease, undefined);

    const agentWrite = h.saga.requestLease(
      {
        incidentId: 'INC-1',
        requesterId: 'strands-sre-01',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        dryRunVerified: true,
        justification: 'Autonomous mitigation attempt',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(agentWrite.execution.status, 'DENIED');

    const flushRedis = h.saga.requestLease(
      {
        incidentId: 'INC-1',
        requesterId: 'alice',
        targetServiceId: 'cart-redis',
        action: 'FlushCache',
        dryRunVerified: true,
        justification: 'Try flushing shared redis',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(flushRedis.execution.status, 'DENIED');
  });

  it('requires dry-run, rejects self-approval, rejects wrong phrase, accepts valid peer witness', () => {
    const h = createHarness();
    const missingDryRun = h.saga.requestLease(
      {
        incidentId: 'INC-2',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        dryRunVerified: false,
        justification: 'No dry run',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(missingDryRun.execution.status, 'DENIED');
    assert.ok(missingDryRun.error?.includes('forbid-invalid-or-unwitnessed-tier1'));

    const waiting = h.saga.requestLease(
      {
        incidentId: 'INC-2',
        requesterId: 'alice',
        targetServiceId: 'promo-engine',
        action: 'ShedTraffic',
        dryRunVerified: true,
        ttlSeconds: 60,
        justification: 'Relieve cart-redis contention',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(waiting.execution.status, 'WAITING_FOR_WITNESS');
    assert.ok(waiting.execution.taskToken);
    const phrase = buildTier1ConsentPhrase('promo-engine', 'ShedTraffic', 'INC-2');

    // Self-approval blocked
    const selfRes = h.saga.submitWitness(
      { executionId: waiting.execution.executionId, witnessId: 'alice', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(selfRes.error, 'SELF_APPROVAL_BLOCKED');

    // Vacationing owner witness blocked
    const vacayRes = h.saga.submitWitness(
      { executionId: waiting.execution.executionId, witnessId: 'maya', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.ok(vacayRes.error?.startsWith('WITNESS_DENIED'));

    // Wrong consent phrase blocked
    const badPhrase = h.saga.submitWitness(
      { executionId: waiting.execution.executionId, witnessId: 'devon', consentPhrase: 'looks good to me' },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(badPhrase.error, 'CONSENT_PHRASE_MISMATCH');

    // Distinct on-duty peer with exact phrase succeeds
    const okRes = h.saga.submitWitness(
      { executionId: waiting.execution.executionId, witnessId: 'devon', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(okRes.execution.status, 'APPROVED');
    assert.ok(okRes.lease);
    assert.equal(okRes.lease.witnesses.length, 1);
    assert.equal(h.ledger.verify().valid, true);
    h.proxy.reset();
  });

  it('requires dual distinct witnesses and SEV-1 severity for Tier 2 Holiday DND breaks', () => {
    const h = createHarness();
    const sev2 = h.saga.requestLease(
      {
        incidentId: 'INC-9',
        requesterId: 'alice',
        targetServiceId: 'checkout-ledger',
        action: 'BreakHolidayDnd',
        ticketSeverity: 'SEV-2',
        dryRunVerified: true,
        justification: 'Minor slowness',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(sev2.execution.status, 'DENIED');

    const sev1 = h.saga.requestLease(
      {
        incidentId: 'INC-9',
        requesterId: 'alice',
        targetServiceId: 'checkout-ledger',
        action: 'BreakHolidayDnd',
        ticketSeverity: 'SEV-1',
        dryRunVerified: true,
        ttlSeconds: 45,
        justification: 'Ledger settlement stall',
      },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(sev1.execution.status, 'WAITING_FOR_WITNESS');
    const phrase = buildTier2DndConsentPhrase('checkout-ledger', 'maya', 'INC-9');

    const first = h.saga.submitWitness(
      { executionId: sev1.execution.executionId, witnessId: 'devon', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(first.execution.status, 'WAITING_FOR_WITNESS');
    assert.equal(first.lease, undefined);

    // Duplicate witness blocked
    const dup = h.saga.submitWitness(
      { executionId: sev1.execution.executionId, witnessId: 'devon', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(dup.error, 'DUPLICATE_WITNESS');

    // Second distinct witness unlocks Tier 2 lease
    const second = h.saga.submitWitness(
      { executionId: sev1.execution.executionId, witnessId: 'priya', consentPhrase: phrase },
      h.actors,
      h.services,
      h.freezeWindow,
    );
    assert.equal(second.execution.status, 'APPROVED');
    assert.ok(second.lease);
    assert.equal(second.lease.tier, 2);
    assert.equal(second.lease.witnesses.length, 2);
    assert.equal(h.ledger.verify().valid, true);
    h.proxy.reset();
  });
});
