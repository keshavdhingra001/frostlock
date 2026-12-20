import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IsAuthorizedCommand } from '@aws-sdk/client-verifiedpermissions';
import {
  buildIsAuthorizedInput,
  crossCheckWithAvp,
  isAuthorizedAvp,
  parseUid,
  toAttributeValue,
  type AvpClientLike,
  type FrostlockAvpRequest,
} from '../src/aws/avp.js';

const request: FrostlockAvpRequest = {
  principal: 'Frostlock::Agent::"strands-sre-01"',
  action: 'Frostlock::Action::"DeployRelease"',
  resource: 'Frostlock::Service::"checkout-ledger"',
  context: { freezeActive: true, hasValidLease: true, stsBreakglassTag: true },
  entities: [
    {
      uid: { type: 'Frostlock::Agent', id: 'strands-sre-01' },
      attrs: { model: 'nova', readOnlyAttested: true, maxTier: 0 },
      parents: [],
    },
    {
      uid: { type: 'Frostlock::Service', id: 'checkout-ledger' },
      attrs: {
        tier: 'tier-0-critical',
        frozen: true,
        ownerId: 'maya',
        ownerOnVacation: true,
        ownerDndActive: true,
        blastRadius: 'CRITICAL',
        sharedWithFrozen: false,
        allowlistedMitigations: ['ReadDiagnostics'],
      },
      parents: [{ type: 'Frostlock::ServiceGroup', id: 'checkout' }],
    },
  ],
};

function mockClient(reply: Record<string, unknown> | Error) {
  const calls: IsAuthorizedCommand[] = [];
  const client: AvpClientLike = {
    send: async (cmd) => {
      calls.push(cmd);
      if (reply instanceof Error) throw reply;
      return reply as never;
    },
  };
  return { client, calls };
}

describe('Amazon Verified Permissions cross-check client', () => {
  it('parses Cedar uids, including bare action names', () => {
    assert.deepEqual(parseUid('Frostlock::Human::"maya"'), { type: 'Frostlock::Human', id: 'maya' });
    assert.deepEqual(parseUid('ShedTraffic', 'Frostlock::Action'), { type: 'Frostlock::Action', id: 'ShedTraffic' });
    assert.throws(() => parseUid('nope'));
  });

  it('maps cedar-wasm JSON values to AVP AttributeValues', () => {
    assert.deepEqual(toAttributeValue(true), { boolean: true });
    assert.deepEqual(toAttributeValue(2), { long: 2 });
    assert.deepEqual(toAttributeValue('SEV-1'), { string: 'SEV-1' });
    assert.deepEqual(toAttributeValue(['a']), { set: [{ string: 'a' }] });
    assert.deepEqual(toAttributeValue({ __entity: { type: 'Frostlock::Role', id: 'sre' } }), {
      entityIdentifier: { entityType: 'Frostlock::Role', entityId: 'sre' },
    });
    assert.deepEqual(toAttributeValue({ a: 1 }), { record: { a: { long: 1 } } });
    assert.throws(() => toAttributeValue(1.5));
  });

  it('builds a faithful IsAuthorized input (principal/action/resource/context/entities)', () => {
    const input = buildIsAuthorizedInput(request, 'ps-123');
    assert.equal(input.policyStoreId, 'ps-123');
    assert.deepEqual(input.principal, { entityType: 'Frostlock::Agent', entityId: 'strands-sre-01' });
    assert.deepEqual(input.action, { actionType: 'Frostlock::Action', actionId: 'DeployRelease' });
    assert.deepEqual(input.resource, { entityType: 'Frostlock::Service', entityId: 'checkout-ledger' });
    assert.deepEqual(input.context.contextMap.freezeActive, { boolean: true });
    assert.equal(input.entities.entityList.length, 2);
    const svc = input.entities.entityList[1];
    assert.deepEqual(svc.attributes?.allowlistedMitigations, { set: [{ string: 'ReadDiagnostics' }] });
    assert.deepEqual(svc.parents, [{ entityType: 'Frostlock::ServiceGroup', entityId: 'checkout' }]);
  });

  it('returns AVP decision and translates determining policy ids back to Frostlock @ids', async () => {
    const { client, calls } = mockClient({
      decision: 'DENY',
      determiningPolicies: [{ policyId: 'AVP-POLICY-1' }],
      errors: [],
    });
    const res = await isAuthorizedAvp(request, {
      client,
      policyStoreId: 'ps-123',
      policyMap: { 'forbid-agent-all-mutations-and-governance': 'AVP-POLICY-1' },
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0] instanceof IsAuthorizedCommand);
    assert.equal(calls[0].input.policyStoreId, 'ps-123');
    assert.equal(res.engine, 'amazon-verified-permissions');
    assert.equal(res.decision, 'DENY');
    assert.deepEqual(res.determiningPolicies, ['forbid-agent-all-mutations-and-governance']);
    assert.deepEqual(res.avpPolicyIds, ['AVP-POLICY-1']);
  });

  it('fails closed when the store is not configured or the AWS call throws', async () => {
    const prev = process.env.FROSTLOCK_AVP_POLICY_STORE_ID;
    delete process.env.FROSTLOCK_AVP_POLICY_STORE_ID;
    try {
      const unconfigured = await isAuthorizedAvp(request, { client: mockClient({ decision: 'ALLOW' }).client });
      assert.equal(unconfigured.decision, 'DENY');
      assert.match(unconfigured.errors[0], /NOT_CONFIGURED/);
    } finally {
      if (prev !== undefined) process.env.FROSTLOCK_AVP_POLICY_STORE_ID = prev;
    }
    const failing = await isAuthorizedAvp(request, {
      client: mockClient(new Error('AccessDeniedException')).client,
      policyStoreId: 'ps-123',
    });
    assert.equal(failing.decision, 'DENY');
    assert.match(failing.errors[0], /FAIL_CLOSED_AVP_CALL_FAILED: AccessDeniedException/);
  });

  it('cross-checks agreement between local cedar-wasm and AVP', async () => {
    const { client } = mockClient({ decision: 'ALLOW', determiningPolicies: [{ policyId: 'p9' }] });
    const agree = await crossCheckWithAvp(request, { decision: 'ALLOW' }, { client, policyStoreId: 'ps' });
    assert.equal(agree.agree, true);
    const disagree = await crossCheckWithAvp(request, { decision: 'DENY' }, { client, policyStoreId: 'ps' });
    assert.equal(disagree.agree, false);
  });
});
