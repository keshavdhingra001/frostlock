import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyring, mintSignedLeaseToken, verifySignedLeaseToken } from '../src/crypto.js';
import { ImmutableAuditLedger } from '../src/ledger.js';

describe('Cryptography & Tamper-Evident Audit Ledger', () => {
  it('mints and verifies Ed25519 signed lease tokens and blocks tampering/expiry', () => {
    const keyring = createKeyring('test-key');
    const now = Date.now();
    const token = mintSignedLeaseToken(keyring, {
      leaseId: 'lease-abc123',
      principalId: 'alice',
      principalKind: 'Human',
      tier: 1,
      targetServiceId: 'promo-engine',
      allowedAction: 'ShedTraffic',
      sagaExecutionId: 'saga-001',
      dryRunDigest: 'deadbeef',
      witnessIds: ['devon'],
      stsBreakglassTag: true,
      stsSessionName: 'frostlock-lease-abc123',
      issuedAtMs: now,
      expiresAtMs: now + 10_000,
      ttlSeconds: 10,
      nonce: 'n-1',
    });

    const ok = verifySignedLeaseToken(keyring.publicKey, token.tokenString, now + 100);
    assert.equal(ok.valid, true);

    const expired = verifySignedLeaseToken(keyring.publicKey, token.tokenString, now + 10_001);
    assert.equal(expired.valid, false);
    if (!expired.valid) assert.equal(expired.reason, 'LEASE_EXPIRED');

    // Flip 1 character in payload segment
    const [b64, sig] = token.tokenString.split('.');
    const mutatedB64 = `${b64.slice(0, -2)}${b64.slice(-2) === 'AA' ? 'BB' : 'AA'}`;
    const tampered = verifySignedLeaseToken(keyring.publicKey, `${mutatedB64}.${sig}`, now + 100);
    assert.equal(tampered.valid, false);
    if (!tampered.valid) assert.equal(tampered.reason, 'INVALID_SIGNATURE');

    // Missing stsBreakglassTag must fail closed
    const untagged = mintSignedLeaseToken(keyring, {
      ...token.payload,
      stsBreakglassTag: false,
    });
    const untaggedRes = verifySignedLeaseToken(keyring.publicKey, untagged.tokenString, now + 100);
    assert.equal(untaggedRes.valid, false);
    if (!untaggedRes.valid) assert.equal(untaggedRes.reason, 'MISSING_STS_BREAKGLASS_TAG');
  });

  it('maintains a valid SHA-256 hash chain + Ed25519 signatures and catches 1-byte tampering', () => {
    const keyring = createKeyring('ledger-test');
    const ledger = new ImmutableAuditLedger(keyring);
    ledger.append({
      eventType: 'FREEZE_ENGAGED',
      actor: 'system',
      summary: 'Holiday freeze engaged',
      payload: { window: 'win-holiday-2026' },
    });
    ledger.append({
      eventType: 'CEDAR_DECISION',
      actor: 'strands-sre-01',
      serviceId: 'promo-engine',
      summary: 'Denied unauthorized deploy',
      payload: { decision: 'DENY' },
    });
    ledger.append({
      eventType: 'LEASE_MINTED',
      actor: 'alice',
      serviceId: 'promo-engine',
      leaseId: 'lease-1',
      summary: 'Minted 60s Tier 1 lease',
      payload: { ttlSeconds: 60 },
    });

    const verified = ledger.verify();
    assert.equal(verified.valid, true);
    assert.equal(verified.count, 3);

    const tamper = ledger.simulateTamperProof(2);
    assert.equal(tamper.originalValid, true);
    assert.equal(tamper.tamperedResult.valid, false);
    assert.equal(tamper.tamperedResult.brokenAtSeq, 2);

    // Live ledger must remain untouched and valid
    assert.equal(ledger.verify().valid, true);
  });
});
