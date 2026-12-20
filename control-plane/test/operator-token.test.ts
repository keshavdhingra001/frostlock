import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startFrostlockServer, isOperatorRoute, type FrostlockRuntime } from '../src/server.js';

const post = (base: string, p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('Operator token gate (FROSTLOCK_OPERATOR_TOKEN)', () => {
  let rt: FrostlockRuntime | null = null;
  afterEach(async () => {
    await rt?.stop();
    rt = null;
  });

  it('classifies operator routes and leaves public demo routes open', () => {
    assert.equal(isOperatorRoute('/api/controls/freeze'), true);
    assert.equal(isOperatorRoute('/api/controls/service/promo-engine'), true);
    assert.equal(isOperatorRoute('/api/controls/actor/alice'), true);
    assert.equal(isOperatorRoute('/api/demo/reset'), true);
    assert.equal(isOperatorRoute('/api/topology/import'), true);
    for (const p of ['/api/cedar/evaluate', '/api/cedar/diff-lab', '/api/graph/investigate', '/api/graph/blast-radius', '/api/leases', '/api/saga/x/witness', '/api/arena/attack', '/api/globe/simulate']) {
      assert.equal(isOperatorRoute(p), false, p);
    }
  });

  it('is open by default (no token configured)', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0, operatorToken: '' });
    const r = await post(rt.baseUrl, '/api/demo/reset', {});
    assert.equal(r.status, 200);
  });

  it('requires the header on operator routes when a token is set, but not on demo-safe routes', async () => {
    rt = await startFrostlockServer({ port: 0, proxyPort: 0, operatorToken: 's3cret-operator' });
    const denied = await post(rt.baseUrl, '/api/controls/freeze', { active: false });
    assert.equal(denied.status, 401);
    assert.equal(((await denied.json()) as { error: string }).error, 'OPERATOR_TOKEN_REQUIRED');
    const wrong = await post(rt.baseUrl, '/api/demo/reset', {}, { 'x-frostlock-operator': 'nope' });
    assert.equal(wrong.status, 401);
    const ok = await post(rt.baseUrl, '/api/demo/reset', {}, { 'x-frostlock-operator': 's3cret-operator' });
    assert.equal(ok.status, 200);

    // Public pages keep working without the token
    const cedar = await post(rt.baseUrl, '/api/cedar/evaluate', {
      principal: 'Frostlock::Agent::"strands-sre-01"',
      action: 'Frostlock::Action::"DeployRelease"',
      resource: 'Frostlock::Service::"checkout-ledger"',
      context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
    });
    assert.equal(cedar.status, 200);

    // Self-approval is an expected refusal: 200 with ok:false + reason
    const lease = (await (await post(rt.baseUrl, '/api/leases', {
      incidentId: 'INC-2026-1224', requesterId: 'alice', targetServiceId: 'promo-engine', action: 'ShedTraffic',
      ttlSeconds: 60, dryRunVerified: true, justification: 'Shed promo traffic to protect frozen checkout',
    })).json()) as { execution: { executionId: string; expectedConsentPhrase: string } };
    const self = await post(rt.baseUrl, `/api/saga/${lease.execution.executionId}/witness`, {
      witnessId: 'alice', consentPhrase: lease.execution.expectedConsentPhrase,
    });
    assert.equal(self.status, 200);
    const selfBody = (await self.json()) as { ok: boolean; reason: string | null };
    assert.equal(selfBody.ok, false);
    assert.ok(selfBody.reason);
  });
});
